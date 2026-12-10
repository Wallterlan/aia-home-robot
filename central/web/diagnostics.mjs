const labels = {
  receiveMs:'Receber a pergunta', transcribeMs:'Transcrever a fala',
  answerMs:'Preparar a resposta', firstAudioMs:'Primeiro áudio do provedor',
  firstPacketMs:'Primeiro áudio enviado pela central', totalMs:'Processamento completo'
};
const ms = n => Number.isFinite(n) && n >= 0 ? `${Math.round(n)} ms` : 'Sem amostra';
export function diagnosticView(metrics = []) {
  const entry = metrics.find(x => x.session === 'independent');
  const timing = entry?.timing;
  const rows = Object.entries(labels).map(([key,label]) => {
    const s = timing?.stages?.[key];
    return {label, count:s?.samples || 0, p50:s?.samples ? ms(s.p50) : 'Sem amostra',
      p95:s?.samples ? ms(s.p95) : 'Sem amostra'};
  });
  const d = entry?.device;
  return {rows, samples:timing?.samples || 0,
    device:d ? {receivedAt:d.receivedAt, first:ms(d.stream_first_ms), headers:ms(d.stream_headers_ms),
      firstWire:ms(d.stream_first_wire_ms), underruns:d.stream_underruns ?? 'Sem amostra',
      volume:Number.isInteger(d.volume_percent) ? `${d.volume_percent}%` : 'Sem amostra'} : null,
    note:'Os tempos da central excluem a captura e a reprodução no aparelho. A última leitura da cabeça pode ser de outra pergunta; os valores não são somados nem subtraídos.'};
}
