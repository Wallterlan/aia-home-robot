import {SAMPLE_RATE, MAX_OUTPUT_BYTES} from './audio.mjs';
import {AIA_READER_INSTRUCTIONS} from './speech-style.mjs';

// A session belongs to exactly one accepted HTTP request. Preparing it sends
// configuration only; the validated answer is supplied later by stream().
// There is no pool, transcript input, automatic response or silent retry.
export async function prepareSpeech(config, signal, Socket) {
  signal?.throwIfAborted();
  if (!config.openaiKey) throw new Error('OPENAI_API_KEY necessária para a voz.');
  if (!Socket) Socket = (await import('ws')).default;
  signal?.throwIfAborted();
  const began = performance.now();
  const socket = new Socket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.voiceModel)}`, {
    headers: {Authorization: `Bearer ${config.openaiKey}`},
    handshakeTimeout: 10000, maxPayload: 4 * 1024 * 1024,
  });
  let done=false, configured=false, requested=false, completed=false, failure=null;
  let openedAt=null, configurationAt=null, readyAt=null, consumedAt=null, requestedAt=null, firstAudioAt=null;
  let size=0, delivery=Promise.resolve(), emit=null, resolveResult, rejectResult;
  let resolveReady, rejectReady;
  const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  // Preparation can fail while STT/answer is running. Retain that failure for
  // stream(), with no unhandled rejection and no retry of the user request.
  ready.catch(()=>{});
  let generationTimer;
  const preparationTimer=setTimeout(()=>finish(new Error('Tempo de preparação da voz esgotado.')),85000);
  preparationTimer.unref?.();
  const abort=()=>finish(new Error('Solicitação de voz cancelada ou tempo esgotado.'));
  function finish(error,value) {
    if(done)return;
    done=true;failure=error||null;
    clearTimeout(preparationTimer);clearTimeout(generationTimer);
    signal?.removeEventListener('abort',abort);
    socket.off('message',message);
    if(error){rejectReady(error);rejectResult?.(error);socket.terminate();}
    else {resolveResult?.(value);if(socket.readyState===1)socket.close();else socket.terminate();}
  }
  function message(bytes) {
    if(done)return;
    try {
      const event=JSON.parse(bytes.toString());
      if(event.type==='error')return finish(new Error('O serviço de voz recusou a solicitação. Confira modelo, créditos e chave.'));
      if(event.type==='session.created'&&!configured){
        configured=true;configurationAt=performance.now();
        socket.send(JSON.stringify({type:'session.update',session:{
          type:'realtime',output_modalities:['audio'],
          audio:{input:{turn_detection:null},output:{format:{type:'audio/pcm',rate:SAMPLE_RATE},voice:config.voice}},
          instructions:AIA_READER_INSTRUCTIONS,
        }}));
      }
      if(event.type==='session.updated'&&configured&&readyAt===null){readyAt=performance.now();resolveReady();}
      if(event.type==='response.output_audio.delta'){
        if(!requested)return finish(new Error('O serviço enviou voz antes da resposta validada.'));
        const chunk=Buffer.from(event.delta,'base64');size+=chunk.length;
        if(size>MAX_OUTPUT_BYTES)return finish(new Error('Resposta de voz muito longa.'));
        if(!chunk.length||chunk.length%2)return finish(new Error('Trecho de áudio inválido.'));
        if(firstAudioAt===null)firstAudioAt=performance.now();
        delivery=delivery.then(()=>{if(done)throw new Error('Voz encerrada.');return emit(chunk);});
        delivery.catch(error=>finish(error));
      }
      if(event.type==='response.done'){
        if(!requested)return finish(new Error('O serviço concluiu voz antes da resposta validada.'));
        if(event.response?.status!=='completed'||!size||size%2)return finish(new Error('O serviço não concluiu um áudio válido.'));
        completed=true;
        const ended=performance.now();
        const stats={bytes:size,firstAudioMs:firstAudioAt-consumedAt,generatedMs:ended-consumedAt,
          preparation:{connectionMs:openedAt===null?null:openedAt-began,
            configurationMs:readyAt-configurationAt,readyMs:readyAt-began,
            readyBeforeAnswer:readyAt<=consumedAt,
            waitAfterAnswerMs:requestedAt-consumedAt,
            firstAudioAfterRequestMs:firstAudioAt-requestedAt}};
        delivery.then(()=>finish(null,stats)).catch(error=>finish(error));
      }
    }catch {finish(new Error('Resposta inválida do serviço de voz.'));}
  }
  socket.on('open',()=>{if(openedAt===null)openedAt=performance.now();});
  socket.on('message',message);
  socket.on('error',()=>finish(new Error('Não consegui conectar ao serviço de voz.')));
  socket.on('close',()=>{if(!done&&!completed)finish(new Error('A conexão de voz terminou antes da resposta.'));});
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  return {
    async stream(text,onChunk) {
      if(requested||consumedAt!==null)throw new Error('Sessão de voz já utilizada.');
      if(typeof text!=='string'||!text.trim()||text.length>2500||typeof onChunk!=='function'){
        const error=new Error('Resposta de voz inválida.');finish(error);throw error;
      }
      consumedAt=performance.now();
      await ready;
      signal?.throwIfAborted();
      if(done)throw failure||new Error('Sessão de voz encerrada.');
      clearTimeout(preparationTimer);
      requested=true;emit=onChunk;requestedAt=performance.now();
      const result=new Promise((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
      generationTimer=setTimeout(abort,60000);generationTimer.unref?.();
      try {
        socket.send(JSON.stringify({type:'response.create',response:{
          conversation:'none',output_modalities:['audio'],max_output_tokens:1800,
          input:[{type:'message',role:'user',content:[{type:'input_text',text:`Leia este texto literalmente:\n${JSON.stringify(text)}`}]}],
        }}));
      }catch {finish(new Error('Não consegui solicitar a voz.'));}
      return result;
    },
    dispose(){if(!done)finish(new Error('Preparação de voz encerrada.'));},
  };
}
