import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const schema = (properties = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const toolDefinitions = [
  { name: 'get_time', description: 'Consultar a data e hora reais no fuso do dono.', parameters: schema() },
  { name: 'save_note', description: 'Guardar uma anotação SOMENTE quando o dono pedir. Não cria alarmes ou lembretes com notificação.', parameters: schema({ text: { type: 'string', description: 'Texto da anotação, até 500 caracteres.' } }) },
  { name: 'list_notes', description: 'Consultar as anotações que o dono pediu para guardar.', parameters: schema() },
];

export class LocalTools {
  constructor(dir, timezone) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, 'notes.json');
    this.timezone = timezone;
    try { this.notes = JSON.parse(readFileSync(this.file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw new Error('Não foi possível ler as anotações. O arquivo foi preservado.'); this.notes = []; }
    if (!Array.isArray(this.notes)) throw new Error('Formato inválido das anotações.');
  }
  save(notes) {
    writeFileSync(this.file + '.tmp', JSON.stringify(notes, null, 2), { mode: 0o600 });
    renameSync(this.file + '.tmp', this.file);
    this.notes = notes;
  }
  clear() { this.save([]); }
  execute(name, args) {
    if (!args || Array.isArray(args) || typeof args !== 'object') return { ok: false, error: 'Argumentos inválidos.' };
    if (!toolDefinitions.some(t => t.name === name)) return { ok: false, error: 'Função não disponível.' };
    const allowed = name === 'save_note' ? ['text'] : [];
    if (Object.keys(args).some(k => !allowed.includes(k))) return { ok: false, error: 'Argumento não permitido.' };
    if (name === 'get_time') return { ok: true, timezone: this.timezone, datetime: new Intl.DateTimeFormat('pt-BR', { timeZone: this.timezone, dateStyle: 'full', timeStyle: 'medium' }).format(new Date()) };
    if (name === 'list_notes') return { ok: true, notes: this.notes };
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 500) return { ok: false, error: 'A anotação precisa ter entre 1 e 500 caracteres.' };
    const text = args.text.trim();
    const existing = this.notes.find(n => n.text === text);
    if (existing) return { ok: true, note: existing, already_saved: true };
    if (this.notes.length >= 50) return { ok: false, error: 'Limite de 50 anotações atingido.' };
    const note = { id: randomUUID(), text, created: new Date().toISOString() };
    try { this.save([...this.notes, note]); return { ok: true, note }; }
    catch { return { ok: false, error: 'Não consegui salvar no disco.' }; }
  }
}
