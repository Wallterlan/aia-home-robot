import { mkdirSync, readFileSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, chmodSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const id = () => randomUUID();
export const normalize = value => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
export function bounded(value, max, label = 'Texto') {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error(`${label} precisa ter de 1 a ${max} caracteres.`);
  return value.trim();
}
export function initialState() {
  return { schema: 1, profiles: [], routines: [], jobs: [], deliveries: [], media: [],
    settings: { quietStart: '00:00', quietEnd: '08:00', autoReadOnSilence: false, location: null, personality: 'acolhedora', maxVoiceTurns: 12 },
    pet: { energy: 80, joy: 70, level: 1, interactions: 0, achievements: [], updatedAt: null } };
}
export function validateState(s) {
  if (!s || s.schema !== 1 || !s.settings || !s.pet) throw new Error('Formato de memória desconhecido; arquivo preservado.');
  for (const key of ['profiles', 'routines', 'jobs', 'deliveries', 'media']) if (!Array.isArray(s[key])) throw new Error('Memória inválida; arquivo preservado.');
  if (s.profiles.length > 12 || s.routines.length > 100 || s.jobs.length > 1000 || s.deliveries.length > 1000 || s.media.length > 100) throw new Error('Limite de armazenamento excedido.');
  const ids = new Set();
  for (const p of s.profiles) {
    if (typeof p.id !== 'string' || ids.has(p.id) || typeof p.name !== 'string' || !['adult', 'child', 'unspecified'].includes(p.role)) throw new Error('Perfil inválido; arquivo preservado.');
    ids.add(p.id);
    for (const key of ['memories', 'items']) if (!Array.isArray(p[key])) throw new Error('Dados de perfil inválidos.');
    if (p.memories.length > 100 || p.items.length > 300) throw new Error('Limite do perfil excedido.');
  }
  return s;
}
export class StateStore {
  constructor(dir, filename = 'aia-state.json') {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, filename);
    try { this.value = validateState(JSON.parse(readFileSync(this.file, 'utf8'))); }
    catch (e) { if (e.code !== 'ENOENT') throw e; this.value = initialState(); }
  }
  snapshot() { return structuredClone(this.value); }
  update(fn) {
    if(this.fault)throw new Error('A memória precisa de recuperação antes de novas alterações.');
    const next = this.snapshot(), result = fn(next);
    if (result?.then) throw new Error('Transações de memória devem ser síncronas.');
    validateState(next);
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    let fd;
    try {
      fd = openSync(tmp, 'wx', 0o600); writeFileSync(fd, JSON.stringify(next, null, 2)); fsyncSync(fd);
      closeSync(fd); fd=undefined; renameSync(tmp, this.file); chmodSync(this.file, 0o600);
    } catch(e) { this.fault=true; throw new Error('Falha ao salvar a memória. Pare o serviço e confira os dados antes de retomar.'); }
    finally { if(fd!==undefined)closeSync(fd); try{unlinkSync(tmp);}catch{} }

    this.value = next;
    return structuredClone(result ?? null);
  }
}
