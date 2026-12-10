import {isPauseCommand} from './conversation.mjs';
export {isPauseCommand} from './conversation.mjs';
import WebSocket, { WebSocketServer } from 'ws';
import { randomBytes } from 'node:crypto';
import {AIA_READER_INSTRUCTIONS} from './speech-style.mjs';

export const LAB_RATE = 24000;
const READER = AIA_READER_INSTRUCTIONS;

// The Pi may spend a single, bounded allowance waiting for its music player.
// Normal work keeps its remaining 55s; neither repeated tools nor a stale
// cleanup can reset a turn's deadline. No playback/PCM timing uses this class.
export class MusicPreparationDeadline {
  constructor({clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,normalMs=55000,preparationMs=90000}={}){
    this.clock=clock;this.setTimer=setTimer;this.clearTimer=clearTimer;
    this.control=new AbortController();this.signal=this.control.signal;
    this.deadline=clock()+normalMs;this.hardDeadline=this.deadline+preparationMs;
    this.allowance=preparationMs;this.used=false;this.hold=null;this.disposed=false;this.arm();
  }
  arm(){
    this.clearTimer(this.timer);if(this.disposed||this.signal.aborted)return;
    const at=Math.min(this.hold?this.hold.until:this.deadline,this.hardDeadline);
    this.timer=this.setTimer(()=>{
      if(this.clock()<at)return this.arm();
      if(this.hold)return this.release(this.hold);
      this.control.abort(new DOMException('O prazo deste pedido terminou.','TimeoutError'));
    },Math.max(0,at-this.clock()));this.timer?.unref?.();
  }
  pause(timeoutMs){
    if(this.disposed||this.signal.aborted||this.clock()>=this.deadline)throw Error('O prazo deste pedido terminou.');
    if(this.used||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>this.allowance)throw Error('Este pedido já tentou preparar a música. Faça um novo pedido para tentar novamente.');
    this.used=true;const hold={started:this.clock(),until:Math.min(this.clock()+timeoutMs,this.hardDeadline)};
    this.hold=hold;this.arm();return ()=>this.release(hold);
  }
  release(hold){
    if(this.disposed||this.hold!==hold)return;
    this.deadline=Math.min(this.hardDeadline,this.deadline+Math.max(0,Math.min(this.clock(),hold.until)-hold.started));
    this.hold=null;this.arm();
  }
  dispose(){this.disposed=true;this.clearTimer(this.timer);this.hold=null;}
}
export function labSessionConfig(config) {
  return { type: 'session.update', session: {
    type: 'realtime', output_modalities: ['audio'], instructions: READER,
    audio: {
      input: { format: {type:'audio/pcm', rate:LAB_RATE},
        transcription: {model:config.transcribeModel, language:'pt', prompt:'Conversa em português brasileiro com AIA, pronunciada Á-ia.'},
        noise_reduction:{type:'far_field'},
        turn_detection:{type:'semantic_vad', eagerness:'medium', create_response:false, interrupt_response:true}},
      output:{format:{type:'audio/pcm',rate:LAB_RATE},voice:config.voice}
    }
  }};
}


// The persistent audio session detects turns and reads answers. All decisions,
// confirmations and history still pass through the existing companion runtime.
export class LabSession {
  constructor(client, config, app, {Socket=WebSocket, clock=Date.now, idleMs=120000, maxMs=1800000,musicPreparationMs=0}={}) {
    this.client=client;this.app=app;this.config=config;this.clock=clock;
    this.owner=Symbol('lab');this.turn=0;this.closed=false;this.ready=false;
    this.inputTurns=new Map();this.responses=new Map();this.seen=new Set();
    this.lastActivity=clock();this.started=this.lastActivity;this.idleMs=idleMs;this.maxMs=maxMs;
    this.musicPreparationMs=musicPreparationMs===90000?90000:0;
    app.acquireLab(this.owner);
    try {
      this.upstream=new Socket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(config.voiceModel)}`, {
        headers:{Authorization:`Bearer ${config.openaiKey}`},handshakeTimeout:10000,maxPayload:2*1024*1024
      });
    } catch(error) {app.releaseLab(this.owner);throw error;}
    this.deadline=setTimeout(()=>this.fail('A conexão de voz demorou. Tente iniciar novamente.'),20000);
    this.timer=setInterval(()=>this.tick(),1000);this.timer.unref?.();
    client.on('message',(data,binary)=>this.fromClient(data,binary));
    client.on('close',()=>this.close('Sessão encerrada.'));
    client.on('error',()=>this.close('Conexão com o navegador encerrada.'));
    this.upstream.on('message',data=>{try{this.fromAPI(JSON.parse(data.toString()));}catch{this.fail('O serviço de voz enviou uma resposta inválida.');}});
    this.upstream.on('error',()=>this.fail('Não consegui conectar ao serviço de voz. Confira a internet.'));
    this.upstream.on('close',()=>{if(!this.closed)this.fail('A conexão de voz caiu. Inicie novamente para retomar.');});
    this.send({type:'state',state:'connecting'});
  }
  send(event) {
    if(this.closed||this.client.readyState!==1)return;
    if(event.type==='state')this.phase=event.state;
    if(this.client.bufferedAmount>2*1024*1024)return this.close('A reprodução atrasou. Inicie novamente.');
    this.client.send(JSON.stringify(event));
  }
  upstreamSend(event) {if(!this.closed&&this.upstream.readyState===1)this.upstream.send(JSON.stringify(event));}
  tick() {
    if(this.closed)return;
    if(this.clock()-this.started>this.maxMs)return this.close('Sessão pausada após 30 minutos. Clique em Retomar para continuar.');
    if(!this.working&&!this.awaitingPlayback&&this.clock()-this.lastActivity>this.idleMs)return this.close('Conversa pausada após dois minutos sem fala. Clique em Retomar quando quiser.');
    if(this.replyStarted&&this.clock()-this.replyStarted>90000)return this.fail('A resposta demorou. Inicie novamente para retomar.');
    if(this.ready&&this.phase==='listening'&&!this.working&&!this.awaitingPlayback&&this.clock()-this.lastActivity>=1500){
      try{const notice=this.app.labNotice?.(this.owner);if(notice){const turn=this.interrupt();this.noticeDelivery=notice.deliveryId;this.playAnswer(notice.text,turn);}}
      catch{this.fail('Não consegui entregar o aviso. Ele permanece no histórico.');}
    }
  }
  fromClient(data,binary) {
    if(this.closed)return;
    if(binary){
      if(!this.ready)return;
      if(!data.length||data.length%2||data.length>19200)return this.fail('Formato de áudio inválido.');
      if(this.upstream.bufferedAmount>192000)return this.fail('A internet não está acompanhando o áudio. Inicie novamente.');
      this.upstreamSend({type:'input_audio_buffer.append',audio:Buffer.from(data).toString('base64')});return;
    }
    let event;try{event=JSON.parse(data.toString());}catch{return this.fail('Mensagem inválida do navegador.');}
    if(event.type==='stop')return this.close('Microfone desligado. Retome quando quiser.');
    if(event.type==='interrupt'){this.interrupt();this.send({type:'state',state:'listening'});return;}
    if(event.type==='played'&&event.turn===this.turn){this.finishNotice(true);this.awaitingPlayback=false;this.answer=null;this.replyStarted=null;this.lastActivity=this.clock();this.send({type:'state',state:'listening'});return;}
    if(event.type==='text'&&this.ready&&typeof event.text==='string'&&event.text.trim()&&event.text.length<=2000){
      const turn=this.interrupt();this.respond(event.text.trim(),turn);
    }
  }
  finishNotice(played){if(!this.noticeDelivery)return;const id=this.noticeDelivery;this.noticeDelivery=null;try{this.app.labNoticeAck?.(this.owner,id,played);}catch{this.send({type:'state',state:'listening',detail:'Não consegui registrar a entrega do aviso.'});}}
  interrupt() {
    this.finishNotice(false);
    this.turn++;this.control?.abort();this.control=null;this.turnDeadline?.dispose();this.turnDeadline=null;this.turnSignal=null;this.working=false;
    if(this.answer)this.app.labInterrupted(this.owner,this.answer);
    this.answer=null;this.awaitingPlayback=false;this.replyStarted=null;
    for(const [id,r] of this.responses)if(!r.done)this.upstreamSend({type:'response.cancel',response_id:id});
    this.responses.clear();this.send({type:'clear',turn:this.turn});return this.turn;
  }
  fromAPI(event) {
    if(this.closed)return;
    if(event.type==='session.created'){this.upstreamSend(labSessionConfig(this.config));return;}
    if(event.type==='session.updated'&&!this.ready){this.ready=true;clearTimeout(this.deadline);this.send({type:'ready',rate:LAB_RATE,idleSeconds:this.idleMs/1000});this.send({type:'state',state:'listening'});return;}
    if(event.type==='input_audio_buffer.speech_started'){
      this.lastActivity=this.clock();const turn=this.interrupt();this.inputTurns.set(event.item_id,turn);
      // Bound bookkeeping even if a provider fails to deliver transcripts.
      if(this.inputTurns.size>32)this.inputTurns.delete(this.inputTurns.keys().next().value);
      this.send({type:'state',state:'hearing'});return;
    }
    if(event.type==='input_audio_buffer.speech_stopped'){
      this.lastActivity=this.clock();if(this.inputTurns.get(event.item_id)===this.turn)this.send({type:'state',state:'transcribing'});return;
    }
    if(event.type==='conversation.item.input_audio_transcription.completed'){
      this.upstreamSend({type:'conversation.item.delete',item_id:event.item_id});
      const turn=this.inputTurns.get(event.item_id);this.inputTurns.delete(event.item_id);
      if(this.seen.has(event.item_id))return;
      this.seen.add(event.item_id);if(this.seen.size>64)this.seen.delete(this.seen.values().next().value);
      if(turn!==this.turn)return;
      const text=event.transcript?.trim();
      if(text&&text.length<=2000)this.respond(text,turn);
      else this.send({type:'state',state:'listening',detail:'Não entendi essa frase. Pode repetir.'});return;
    }
    if(event.type==='conversation.item.input_audio_transcription.failed'){
      this.upstreamSend({type:'conversation.item.delete',item_id:event.item_id});
      if(this.inputTurns.get(event.item_id)===this.turn)this.send({type:'state',state:'listening',detail:'Não consegui entender. Pode repetir.'});
      this.inputTurns.delete(event.item_id);return;
    }
    if(event.type==='response.created'){
      const turn=Number(event.response?.metadata?.lab_turn),id=event.response.id;
      if(turn!==this.turn){this.upstreamSend({type:'response.cancel',response_id:id});return;}
      this.responses.set(id,{turn,size:0,done:false});return;
    }
    if(event.type==='response.output_audio.delta'){
      const response=this.responses.get(event.response_id);
      if(!response||response.turn!==this.turn)return;
      const chunk=Buffer.from(event.delta,'base64');response.size+=chunk.length;
      if(chunk.length%2||response.size>LAB_RATE*2*60)return this.fail('Resposta de áudio fora do limite.');
      this.send({type:'audio',turn:this.turn,audio:event.delta});return;
    }
    if(event.type==='response.done'){
      const r=this.responses.get(event.response.id);
      if(!r||r.turn!==this.turn)return;
      r.done=true;
      if(event.response.status!=='completed'||!r.size){
        this.interrupt();this.send({type:'state',state:'listening',detail:'A fala foi interrompida. Pode continuar.'});return;
      }
      this.send({type:'audio_end',turn:this.turn});return;
    }
    if(event.type==='error') {
      // Cancellation can race VAD's automatic cancellation; this is benign.
      if(['response_cancel_not_active','response_cancel_not_found','item_not_found'].includes(event.error?.code))return;
      this.fail('O serviço de voz recusou a sessão. Confira conexão, créditos e modelo no Mac.');
    }
  }
  async respond(text,turn) {
    if(this.closed||turn!==this.turn)return;
    this.lastActivity=this.clock();
    this.send({type:'transcript',role:'user',text,turn});
    if(isPauseCommand(text))return this.close('Microfone desligado a seu pedido. Clique em Retomar quando quiser.');
    const control=new AbortController();this.control=control;this.working=true;
    const deadline=this.musicPreparationMs?new MusicPreparationDeadline({clock:this.clock,preparationMs:this.musicPreparationMs}):null;
    const signal=AbortSignal.any([control.signal,deadline?.signal||AbortSignal.timeout(55000)]);
    this.turnDeadline=deadline;this.turnSignal=signal;
    this.send({type:'state',state:'thinking'});
    try {
      const answer=await this.app.labText(this.owner,text,signal);
      signal.throwIfAborted();
      if(this.closed||control.signal.aborted||turn!==this.turn)return;
      this.playAnswer(answer,turn);
    } catch(error) {
      if(this.closed||control.signal.aborted||turn!==this.turn)return;
      this.working=false;this.send({type:'state',state:'listening',detail:'Não consegui concluir. Se pediu uma alteração, consulte antes de repetir.'});
    } finally {
      deadline?.dispose();if(this.turnDeadline===deadline){this.turnDeadline=null;if(this.turnSignal===signal)this.turnSignal=null;}
    }
  }
  beginMusicPreparation(signal,timeoutMs){
    // Only the exact active tool signal may spend this turn's allowance.
    // Direct non-turn callers do not alter a deadline or create one.
    if(!this.turnDeadline){if(this.working)throw Error('Este turno não permite ampliar o prazo.');return ()=>{};}
    if(signal!==this.turnSignal||signal?.aborted||!this.working||this.closed)throw Error('A preparação pertence a uma conversa encerrada.');
    return this.turnDeadline.pause(timeoutMs);
  }
  playAnswer(answer,turn){
    if(this.closed||turn!==this.turn)return;
      this.answer=answer;this.working=false;this.awaitingPlayback=true;this.replyStarted=this.clock();
      this.send({type:'transcript',role:'assistant',text:answer,turn});
      this.send({type:'state',state:'speaking'});
      this.upstreamSend({type:'response.create',response:{conversation:'none',output_modalities:['audio'],max_output_tokens:1800,
        metadata:{lab_turn:String(turn)},instructions:READER,
        input:[{type:'message',role:'user',content:[{type:'input_text',text:`Leia este texto literalmente:\n${JSON.stringify(answer)}`}]}]}});
  }
  fail(reason) {this.send({type:'error',message:reason});this.close(reason);}
  close(reason='Sessão encerrada.') {
    if(this.closed)return;
    this.interrupt();this.send({type:'stopped',reason});this.closed=true;
    clearTimeout(this.deadline);clearInterval(this.timer);
    if(this.upstream.readyState===1)this.upstream.close();else if(this.upstream.readyState!==3)this.upstream.terminate();
    if(this.client.readyState===1)this.client.close(1000,'Sessão encerrada');
    this.app.releaseLab(this.owner);
  }
}

export function attachLab(panel,config,app,authorized,{Session=LabSession}={}) {
  const tickets=new Map(),sessions=new Set();
  const wss=new WebSocketServer({noServer:true,maxPayload:20000,perMessageDeflate:false});
  const prune=()=>{for(const [key,expiry] of tickets)if(expiry<Date.now())tickets.delete(key);};
  panel.on('upgrade',(req,socket,head)=>{
    const deny=()=>{socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();};
    let url;try{url=new URL(req.url,'http://localhost');}catch{return deny();}
    const host=req.headers.host||'',key=url.searchParams.get('ticket');prune();
    if(url.pathname!=='/lab/socket'||!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)||req.headers.origin!==`http://${host}`||!authorized(req)||!tickets.has(key))return deny();
    tickets.delete(key);
    wss.handleUpgrade(req,socket,head,client=>{
      try{const session=new Session(client,config,app);sessions.add(session);client.once('close',()=>sessions.delete(session));}
      catch{client.send(JSON.stringify({type:'error',message:'AIA já está em uso. Pause a outra sessão e tente novamente.'}));client.close();}
    });
  });
  panel.on('close',()=>{for(const session of sessions)session.close('Serviço encerrado.');wss.close();});
  return {
    ticket(){if(!config.openaiKey)throw new Error('A chave OpenAI precisa estar configurada no Mac.');if(app.busy())throw new Error('AIA já está em uso. Pause a outra sessão.');prune();if(tickets.size>=8)tickets.delete(tickets.keys().next().value);const key=randomBytes(24).toString('hex');tickets.set(key,Date.now()+30000);return key;},
    close(){for(const session of sessions)session.close('Serviço encerrado.');}
  };
}
