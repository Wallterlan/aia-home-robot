// Short-lived references to messages already listed. No body or credential is stored.
const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9@. ]/g, ' ').replace(/\s+/g, ' ').trim();
export const emailSelectionKey = (profileId, revision = 0) => JSON.stringify([profileId, revision]);
export const isLatestEmail = value => /^(?:o |a |email |e mail |mensagem )*(?:mais recente|ultimo|ultima|latest|most recent|newest)$/.test(normalize(value));
const positions = new Map(['primeiro primeira first', 'segundo segunda second', 'terceiro terceira third', 'quarto quarta fourth', 'quinto quinta fifth', 'sexto sexta sixth', 'setimo setima seventh', 'oitavo oitava eighth', 'nono nona ninth', 'decimo decima tenth'].flatMap((words, i) => words.split(' ').map(word => [word, i])));

export class EmailSelection {
  constructor(clock = Date.now) { this.clock = clock; this.lists = new Map(); }
  prune() {
    for (const [key, value] of this.lists) if (value.until <= this.clock()) this.lists.delete(key);
    while (this.lists.size > 12) this.lists.delete(this.lists.keys().next().value);
  }
  remember(key, messages) {
    this.prune(); this.lists.delete(key);
    this.lists.set(key, {until: this.clock() + 900000, cursor: null, rows: messages.map(({id, from, subject, date}) => ({id, from, subject, date}))});
    this.prune();
  }
  clear(provider) {
    // Never renumber a previously announced list after removing an account.
    for (const [key, value] of this.lists) if (value.rows.some(row => row.id.startsWith(provider + ':'))) this.lists.delete(key);
  }
  resolve(key, item, provider = 'all') {
    this.prune();
    const list = this.lists.get(key);
    if (!list) throw Error('Liste os e-mails novamente; depois diga, por exemplo, “leia o primeiro”.');
    const rows = list.rows.filter(row => provider === 'all' || row.id.startsWith(provider + ':'));
    if (!rows.length) throw Error('Não há e-mails dessa conta na última lista. Peça para consultar essa conta primeiro.');
    let reference = normalize(item).replace(/^(?:leia|ler|le|abra|abrir|resuma|resumir)\s+/, '').replace(/[.]+$/, '').trim();
    let row;
    if (isLatestEmail(reference)) {
      const dated = rows.map(row => ({row, time: Date.parse(row.date)})).filter(x => Number.isFinite(x.time));
      if (dated.length !== rows.length && provider === 'all' && new Set(rows.map(r => r.id.split(':')[0])).size > 1) throw Error('Diga de qual conta deseja ler o mais recente: Gmail ou Outlook.');
      row = dated.length === rows.length ? dated.reduce((a, b) => b.time > a.time ? b : a).row : rows[0];
    } else {
      const short = reference.replace(/^(?:o |a |email |e mail |mensagem |numero |item )+/, '').trim();
      const numeric = /^(\d{1,2})(?:o|a)?$/.exec(short);
      const index = positions.get(short) ?? (numeric ? Number(numeric[1]) - 1 : undefined);
      if (index !== undefined) row = rows[index];
      else if (/^(proximo|proxima|next|anterior|previous)$/.test(short)) {
        const current = rows.findIndex(r => r.id === list.cursor);
        const backwards = /^(anterior|previous)$/.test(short);
        row = rows[current < 0 ? (backwards ? -1 : 0) : current + (backwards ? -1 : 1)];
      } else if (/^(esse|este|essa|esta|mesmo|mesma|novamente|again)$/.test(short) && list.cursor) row = rows.find(r => r.id === list.cursor);
      else if (!short && rows.length === 1) row = rows[0];
      else if (short) {
        const term = reference.replace(/^(?:o |a |email |e mail |mensagem )+/, '').replace(/^(?:do |da |de |sobre |assunto )+/, '').replace(/[.]+$/, '').trim();
        const matches = term.length >= 3 ? rows.filter(r => normalize(r.subject).includes(term) || normalize(r.from).includes(term)) : [];
        if (matches.length > 1) throw Error('Há mais de um e-mail com essa referência. Diga o assunto ou a posição na lista.');
        row = matches[0];
      }
    }
    if (!row) throw Error('Não identifiquei esse e-mail na última lista. Diga o assunto ou a posição, como “o primeiro” ou “o segundo”.');
    return row.id;
  }
  read(key, id) { const list = this.lists.get(key); if (list?.rows.some(row => row.id === id)) list.cursor = id; }
}
