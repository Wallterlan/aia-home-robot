import {AIA_READER_INSTRUCTIONS} from './speech-style.mjs';

export const SAMPLE_RATE = 24000;
export const MAX_INPUT_BYTES = SAMPLE_RATE * 2 * 10;
export const MAX_OUTPUT_BYTES = SAMPLE_RATE * 2 * 40;

export function validatePCM(pcm, maxBytes=MAX_INPUT_BYTES) {
  if (pcm.length < SAMPLE_RATE / 2 || pcm.length > maxBytes || pcm.length % 2) throw new Error(`Áudio inválido: use PCM16 LE mono, 24 kHz, de 0,25 a ${maxBytes / (SAMPLE_RATE * 2)} segundos.`);
  let sum = 0;
  for (let i = 0; i < pcm.length; i += 2) sum += pcm.readInt16LE(i) ** 2;
  if (Math.sqrt(sum / (pcm.length / 2)) < 50) throw new Error('Áudio muito baixo ou silencioso. Confira o microfone e tente novamente.');
}
export function wavFromPCM(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
export function testTone() {
  const result = Buffer.alloc(SAMPLE_RATE * 2 / 2);
  for (let i = 0; i < result.length / 2; i++) {
    const envelope = Math.min(1, i / 300, (result.length / 2 - i) / 300);
    result.writeInt16LE(Math.round(1600 * envelope * Math.sin(2 * Math.PI * 440 * i / SAMPLE_RATE)), i * 2);
  }
  return result;
}

export async function transcribe(pcm, config, signal, fetcher = fetch) {
  if (!config.openaiKey) throw new Error('A voz desta versão precisa de OPENAI_API_KEY, inclusive quando Claude responde ao texto.');
  const form = new FormData();
  form.append('model', config.transcribeModel);
  // The assistant conversation is Brazilian Portuguese. Explicit language
  // avoids automatic language detection on short replies without biasing text.
  form.append('language', 'pt');
  form.append('file', new Blob([wavFromPCM(pcm)], { type: 'audio/wav' }), 'c3.wav');
  const response = await fetcher('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${config.openaiKey}` }, body: form, signal });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Transcrição indisponível (HTTP ${response.status}).`); }
  const text = (await response.json()).text?.trim();
  if (!text) throw new Error('Não entendi o áudio. Tente novamente.');
  return text;
}

// Text -> speech via Realtime. No deprecated /audio/speech dependency.
export function speak(text, config, signal, Socket) {
  return runSpeech(text, config, signal, null, Socket);
}
export function streamSpeak(text, config, signal, onChunk, Socket) {
  if(typeof onChunk!=='function')throw new Error('Destino de áudio necessário.');
  return runSpeech(text, config, signal, onChunk, Socket);
}
async function runSpeech(text, config, signal, onChunk, Socket) {
  if (!config.openaiKey) throw new Error('OPENAI_API_KEY necessária para a voz.');
  if (!Socket) Socket = (await import('ws')).default;
  return new Promise((resolve, reject) => {
    const socket = new Socket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.voiceModel)}`, {
      headers: { Authorization: `Bearer ${config.openaiKey}` }, handshakeTimeout: 10000, maxPayload: 4 * 1024 * 1024,
    });
    let done = false, started = false, size = 0, completed = false;
    const began=Date.now();let firstAudioMs=null,delivery=Promise.resolve();
    const chunks = [];
    const finish = (error, value) => {
      if (done) return;
      done = true; signal?.removeEventListener('abort', abort);
      clearTimeout(timeout);
      if (socket.readyState === 1) socket.close(); else socket.terminate();
      error ? reject(error) : resolve(value);
    };
    const abort = () => finish(new Error('Solicitação de voz cancelada ou tempo esgotado.'));
    const timeout = setTimeout(abort, onChunk ? 60000 : 45000);
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish(new Error('Não consegui conectar ao serviço de voz.')));
    socket.on('close', () => { if (!done&&!completed) finish(new Error('A conexão de voz terminou antes da resposta.')); });
    socket.on('message', bytes => {
      if (done) return;
      try {
        const e = JSON.parse(bytes.toString());
        if (e.type === 'error') return finish(new Error('O serviço de voz recusou a solicitação. Confira modelo, créditos e chave.'));
        if (e.type === 'session.created') socket.send(JSON.stringify({ type: 'session.update', session: {
          type: 'realtime', output_modalities: ['audio'],
          audio: { input: { turn_detection: null }, output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, voice: config.voice } },
          instructions: AIA_READER_INSTRUCTIONS,
        } }));
        if (e.type === 'session.updated' && !started) {
          started = true;
          socket.send(JSON.stringify({ type: 'response.create', response: {
            conversation: 'none', output_modalities: ['audio'], max_output_tokens: 1800,
            input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Leia este texto literalmente:\n${JSON.stringify(text)}` }] }],
          } }));
        }
        if (e.type === 'response.output_audio.delta') {
          const chunk = Buffer.from(e.delta, 'base64'); size += chunk.length;
          if (size > MAX_OUTPUT_BYTES) return finish(new Error('Resposta de voz muito longa.'));
          if(!chunk.length||chunk.length%2)return finish(new Error('Trecho de áudio inválido.'));
          if(firstAudioMs===null)firstAudioMs=Date.now()-began;
          if(onChunk){delivery=delivery.then(()=>{if(done)throw new Error('Voz encerrada.');return onChunk(chunk);});delivery.catch(error=>finish(error));}
          else chunks.push(chunk);
        }
        if (e.type === 'response.done') {
          if (e.response?.status !== 'completed' || !size || size % 2) return finish(new Error('O serviço não concluiu um áudio válido.'));
          completed=true;const stats={bytes:size,firstAudioMs,generatedMs:Date.now()-began};
          delivery.then(()=>finish(null,onChunk?stats:Buffer.concat(chunks))).catch(error=>finish(error));
        }
      } catch { finish(new Error('Resposta inválida do serviço de voz.')); }
    });
    if (signal?.aborted) abort();
  });
}
