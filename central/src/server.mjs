import {acquireDataLock} from './data-lock.mjs';
import {TimingWindow} from './timing-window.mjs';
import {printerNoticeText} from './printer-notice.mjs';
import {PreparedHeadNotices} from './prepared-head-notices.mjs';
import { createServer } from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { LocalTools, toolDefinitions } from './tools.mjs';
import { Companion, companionTools, confirmationInput } from './runtime.mjs';
import {guardProfileConfirmation,pendingKind,preservePendingForProfileTool} from './profile-confirmation.mjs';
import {answerResumedProfileRequest,attachResumePresentation} from './profile-resume.mjs';
import { StateStore } from './state.mjs';
import { Display } from './display.mjs';
import { Integrations } from './integrations.mjs';
import { buildPanel } from './panel.mjs';
import { makeProvider } from './providers.mjs';
import { validatePCM, transcribe, speak, streamSpeak, testTone, MAX_INPUT_BYTES } from './audio.mjs';
import { prepareSpeakerPCM } from './playback.mjs';
import {prepareSpeech} from './prepared-speech.mjs';
import {writeVoiceStream,STREAM_PROFILE} from './voice-stream.mjs';
import {PROFILE as COMPACT_INPUT_PROFILE,INPUT_TYPE as COMPACT_INPUT_TYPE,maxWireBytes,decodeCompact} from './ima-adpcm.mjs';
import {HEAD_CONVERSATION_PROTOCOL,HEAD_CAPTURE_BYTES,HEAD_CONVERSATION_INSTRUCTIONS,HEAD_INTERRUPTION_INSTRUCTIONS,isPauseCommand} from './conversation.mjs';
import {readRequestBody as readBody,DEFAULT_INPUT_TIMEOUT_MS,VOICE_INPUT_TIMEOUT_MS,PROGRESSIVE_UPLOAD_PROFILE} from './voice-input.mjs';

function authorized(header, token) {
  const a = Buffer.from(header || ''), b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
function reply(res, status, body, type = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extraHeaders }); res.end(data);
}

export function buildServer(config, injected = {}) {
  const tools = new LocalTools(config.dataDir, config.timezone);
  const store=injected.store||new StateStore(config.dataDir), display=new Display(store,config.dataDir);
  const integrations=new Integrations(config,store,{...injected.integrationsOptions,body:injected.bodyConversation});
  const companion=new Companion(config,{store,display,integrations});
  let labOwner = null, labBoundary=false, headConversation=false, headInterruptible=false, headOutput=null, deviceConversationUntil=0;
  const headActive=()=>Date.now()<deviceConversationUntil;
  const provider = injected.provider || makeProvider(config,fetch,{tools:[...toolDefinitions,...companionTools],context:()=>companion.context(),operatingInstructions:()=>labOwner?'\nMODO ATUAL: laboratório de conversa, conversa contínua já iniciada. Este modo substitui as instruções anteriores de ativação: a pessoa NÃO precisa dizer Olá, AIA nem apertar botão entre frases. Microfone e alto-falantes são do aparelho que abriu a conversa. Ela pode interromper sua fala; o aplicativo interrompe a reprodução. A sessão pode ser pausada pelo botão Pausar ou dizendo pausar conversa. Não alegue que reconhece a identidade pela voz. Respostas curtas e naturais, sem repetir saudações nem terminar toda resposta com outra pergunta. Considere o contexto dos turnos anteriores. Imagens e jogos aparecem no navegador; não afirme entrega à cabeça. Avisos do perfil podem ser falados em uma pausa desta conversa já aberta, respeitando o silêncio configurado. O silêncio nunca confirma conclusão nem inicia uma leitura.':headConversation?(headInterruptible?HEAD_INTERRUPTION_INSTRUCTIONS:HEAD_CONVERSATION_INSTRUCTIONS):''});
  const hear = injected.transcribe || transcribe, say = injected.speak || speak, sayStream = injected.streamSpeak || streamSpeak;
  const headNotices=new PreparedHeadNotices({companion,config,speak:say});
  const prepare = injected.prepareSpeech || (injected.streamSpeak ? null : prepareSpeech);
  let history = [], busy = false, deviceStatus = null, revision=0, activeRequest=null, sharedProfileContext=null;
  const timingWindow=new TimingWindow();
  const metrics={turns:0,errors:0,interruptions:0,lastLatencyMs:null,lastVoiceTiming:null,lastFailure:null,lastProfileConfirmation:null};
  const proposalSources=new WeakMap();
  const execute=(name,args,signal)=>{if(name==='get_time')return tools.execute(name,args);if(name==='save_note')return companion.execute('organize',{action:'add',kind:'note',text:args.text,id:null,due_at:null},signal);if(name==='list_notes'){const p=companion.profile();return p?{ok:true,notes:p.items.filter(i=>i.kind==='note').map(i=>({text:i.text,id:i.id}))}:{ok:false,error:'Apresente-se primeiro para consultar suas anotações.'};}return companion.execute(name,args,signal);};
  const answerTextBase=async(text,signal)=>{
    signal?.throwIfAborted();
    if(injected.store){
      if(companion.activeId&&!companion.profile())companion.setActive(null);
      const p=companion.profile(),signature=JSON.stringify(p?{id:p.id,name:p.name,role:p.role,policy:p.policy,memories:p.memories}:null);
      if(sharedProfileContext!==null&&signature!==sharedProfileContext){history=[];companion.pending=null;}
      sharedProfileContext=signature;
    }
    const before=companion.pending;
    const confirmation={pendingBefore:pendingKind(before),pendingAfter:'none',activeBefore:!!companion.profile(),activeAfter:false,nativeHandled:false,confirmationInput:confirmationInput(text,before,name=>companion.namedProfile(name)),source:before?proposalSources.get(before)||'none':'none'};
    try {
    const native=await injected.bodyConversation?.native(text)||companion.handle(text);
    confirmation.nativeHandled=!!native;
    if(native&&companion.pending&&companion.pending!==before){proposalSources.set(companion.pending,'native');confirmation.source='native';}
    if(revision!==companion.contextRevision){history=[];revision=companion.contextRevision;}
    if(injected.store){const p=companion.profile();sharedProfileContext=JSON.stringify(p?{id:p.id,name:p.name,role:p.role,policy:p.policy,memories:p.memories}:null);}
    const messages=[...history,{role:'user',content:text}];
    // Preserve what the person said even if they interrupt the pending answer.
    history=messages.slice(-12);
    let answer;
    if(native?.resumeRequest)answer=await answerResumedProfileRequest({companion,request:native.resumeRequest,provider,signal});
    else if(native?.reading)answer=companion.startReading(native.readingId,native.jobId);
    else if(native?.external){const result=await integrations.perform(native.external,signal);answer=result.text;}
    else {
      let mailContentReturned=false,toolProfileProposal=false,protectedPending=null;
      answer=native?.text||await provider(messages,async(name,args)=>{
        if(signal?.aborted)return {ok:false,error:'Solicitação cancelada.'};
        const preserved=preservePendingForProfileTool(companion,text,name,args);
        if(preserved){protectedPending=companion.pending;return preserved;}
        const previous=companion.pending,result=await execute(name,args,signal);
        if(companion.pending&&companion.pending!==previous){proposalSources.set(companion.pending,'tool');confirmation.source='tool';}
        if(companion.pending?.kind==='profile'&&result?.pending)toolProfileProposal=true;
        if(name==='integration'&&args?.service==='email'&&['list','unread','read'].includes(args.action)&&result?.ok===true&&!result.pending&&Array.isArray(result.messages)&&result.messages.length)mailContentReturned=true;
        return result;
      },signal);
      signal?.throwIfAborted();
      if(!native){
        const beforeGuard=companion.pending;
        const guarded=guardProfileConfirmation({companion,input:text,answer,mailContentReturned,toolProfileProposal,protectedPending});
        answer=guarded.answer;
        if(guarded.handled){confirmation.source='guard';if(companion.pending&&companion.pending!==beforeGuard)proposalSources.set(companion.pending,'guard');}
        if(companion.pending&&companion.pending!==before)attachResumePresentation(companion.pending,text);
      }
    }
    signal?.throwIfAborted();
    if(typeof answer!=='string'||!answer.trim()||answer.length>2500)throw new Error('Resposta excedeu o tamanho permitido.');
    history=[...messages,{role:'assistant',content:answer}].slice(-12);
    return answer;
    }finally{
      confirmation.pendingAfter=pendingKind(companion.pending);confirmation.activeAfter=!!companion.profile();
      metrics.lastProfileConfirmation=confirmation;
    }
  };
  const answerText=(text,signal)=>injected.bodyConversation?injected.bodyConversation.turn(text,signal,companion,()=>answerTextBase(text,signal)):answerTextBase(text,signal);
  const metadata=()=>({'X-AIA-Continue':companion.wantsFollowup()?'1':'0','X-AIA-Screen':String(display.screen.revision),'X-AIA-Mode':display.screen.mode,'X-AIA-Turns':String(store.snapshot().settings.maxVoiceTurns)});
  const capabilities=()=>({ok:true,provider:config.provider,voice:config.provider==='mock'?'test-tone':config.openaiKey?'configured':'not-configured',speakerProfile:'speaker-v1',version:'AIA-DUPLEX-01',interruptionProfile:'duplex-v1',interruptAckProfile:'ready-v1',connectionProfile:'keep-alive-v1',streamProfile:STREAM_PROFILE,uploadProfile:PROGRESSIVE_UPLOAD_PROFILE,inputAudioProfile:COMPACT_INPUT_PROFILE,busy:busy||!!labOwner||headActive()});
  const readyInterrupt=async(req,res)=>{
    // The one deadline includes receiving JSON and finishing the exact old
    // request. It is not a reservation for a subsequent voice request.
    const deadline=performance.now()+2000,waiting=new AbortController();
    const closed=()=>waiting.abort('disconnected');
    const timer=setTimeout(()=>waiting.abort('deadline'),2000);timer.unref?.();
    res.once('close',closed);
    const check=()=>{if(performance.now()>=deadline)waiting.abort('deadline');waiting.signal.throwIfAborted();};
    const wait=promise=>new Promise((resolve,reject)=>{
      const abort=()=>{clean();reject(waiting.signal.reason);};
      const clean=()=>waiting.signal.removeEventListener('abort',abort);
      waiting.signal.addEventListener('abort',abort,{once:true});
      Promise.resolve(promise).then(value=>{clean();resolve(value);},error=>{clean();reject(error);});
      if(waiting.signal.aborted)abort();
    });
    try{
      // Unlike the legacy iterator, timeout stops reading without destroying
      // the socket before the bounded 503/Connection: close response is sent.
      const body=await new Promise((resolve,reject)=>{
        const chunks=[];let bytes=0;
        const clean=()=>{req.off('data',data);req.off('end',end);req.off('error',error);req.off('aborted',aborted);waiting.signal.removeEventListener('abort',abort);};
        const error=e=>{clean();req.pause();reject(e);};
        const aborted=()=>{waiting.abort('disconnected');error('disconnected');};
        const abort=()=>error(waiting.signal.reason);
        const data=part=>{bytes+=part.length;if(bytes>1024)return error('body_limit');chunks.push(part);};
        const end=()=>{clean();resolve(Buffer.concat(chunks,bytes));};
        req.once('end',end);req.once('error',error);req.once('aborted',aborted);
        waiting.signal.addEventListener('abort',abort,{once:true});req.on('data',data);
        if(req.destroyed||req.aborted)aborted();else if(waiting.signal.aborted)abort();
      });
      check();const input=JSON.parse(body.toString());
      if(typeof input.replyId!=='string'||!Number.isInteger(input.playedMs)||input.playedMs<0||input.playedMs>40000)return reply(res,400,'Interrupção inválida.');
      const output=headOutput;
      if(!output||input.replyId!==output.id)return reply(res,409,'Resposta já substituída.');
      // A late acknowledgement never aborts a newer request or another owner.
      if(labOwner||(activeRequest&&activeRequest!==output.control)||(busy&&!activeRequest))return reply(res,409,'AIA está em uso.');
      if(!output.interrupted){
        output.interrupted=true;metrics.interruptions++;
        const last=history.at(-1);
        if(last?.role==='assistant'&&last.content===output.text)last.content='[A pessoa interrompeu esta resposta durante a reprodução. Não presuma que ouviu a resposta completa. Ações já realizadas não foram desfeitas; não as repita automaticamente.]';
        output.control.abort('head_interrupt');
        void injected.bodyConversation?.interrupt().catch(()=>{});
      }
      await wait(output.completed);check();
      if(headOutput!==output||labOwner||busy||activeRequest)return reply(res,409,'Resposta substituída ou AIA em uso.');
      const keepAlive=req.httpVersion==='1.1'&&!String(req.headers.connection||'').toLowerCase().split(',').map(x=>x.trim()).includes('close');
      return reply(res,200,'Interrompido.',undefined,{'X-AIA-Interrupt-Ack':'ready-v1',
        ...(keepAlive?{'Connection':'keep-alive','Keep-Alive':'timeout=35','X-AIA-Connection':'keep-alive-v1'}:{'Connection':'close'})});
    }catch{
      if(res.destroyed||res.writableEnded||waiting.signal.reason==='disconnected')return;
      return reply(res,waiting.signal.reason==='deadline'?503:400,
        waiting.signal.reason==='deadline'?'Interrupção ainda em encerramento.':'Interrupção inválida.',undefined,{'Connection':'close'});
    }finally{clearTimeout(timer);res.off('close',closed);}
  };
  const maintenanceAbort=new AbortController();
  const tick=injected.maintenance===false?null:setInterval(()=>{void integrations.pollPrinter(maintenanceAbort.signal).catch(()=>{metrics.errors++;});try{companion.scheduler.tick();headNotices.sweep();if(companion.pending&&companion.pending.expiresAt<Date.now())companion.pending=null;if(companion.notice&&Date.parse(companion.notice.dueAt)+300000<Date.now())companion.notice=null;}catch{metrics.errors++;}},2000);tick?.unref();
  const server = createServer(async (req, res) => {
    // No CORS access: this API is for the device and local client.
    if (req.headers.origin) return reply(res, 403, 'Acesso por página externa não permitido.');
    if (req.url === '/health' && req.method === 'GET') return reply(res, 200, JSON.stringify(config.publicHealthMinimal ? { ok: true } : capabilities()), 'application/json');
    if (!authorized(req.headers.authorization, config.token)) return reply(res, 401, 'Token do C3 inválido.');
    if(req.url==='/v1/device/capabilities'&&req.method==='GET')return reply(res,200,JSON.stringify({...capabilities(),...headNotices.capabilities()}),'application/json');
    if(req.url==='/v1/device/frame'&&req.method==='GET')return reply(res,200,display.frame||Buffer.alloc(0),'application/octet-stream',metadata());
    if(req.url==='/v1/device/metrics'&&req.method==='GET')return reply(res,200,JSON.stringify(metrics),'application/json');
    if(req.url==='/v1/device/ack'&&req.method==='POST'){try{const data=JSON.parse((await readBody(req,1024)).toString());if(data.revision!==undefined)display.acknowledged(data.revision);if(data.deliveryId)companion.scheduler.acknowledge(data.deliveryId,data.played===true);return reply(res,200,'OK');}catch{return reply(res,400,'Confirmação inválida.');}}
    if(req.url==='/v1/device/event'&&req.method==='GET'){
      if(busy||labOwner||headActive()||companion.games.state||companion.pending)return reply(res,204,'',undefined,metadata());
      let prepared;
      try{
        companion.scheduler.tick();prepared=headNotices.poll(companion.activeId);
        if(!prepared)return reply(res,204,'',undefined,metadata());
        if(prepared.failed)return reply(res,502,'Não consegui falar o aviso. Ele permanece no histórico.');
        const {event,pcm}=prepared;companion.notice=event.job.kind==='printer'?null:event.job;
        return reply(res,200,pcm,'audio/pcm',{'X-C3-Playback':'speaker-v1','X-AIA-Delivery':event.id,...metadata()});
      }catch{
        if(prepared?.event){try{companion.scheduler.acknowledge(prepared.event.id,false);}catch{}companion.notice=null;}
        return reply(res,502,'Não consegui falar o aviso. Ele permanece no histórico.');
      }
    }
    if(req.url==='/v1/device/interrupt'){
      if(req.method!=='POST'||req.headers['content-type']!=='application/json')return reply(res,415,'Use JSON.');
      if(req.headers['x-aia-interrupt-ack']!==undefined){
        if(req.headers['x-aia-interrupt-ack']!=='ready-v1')return reply(res,400,'Perfil de confirmação desconhecido.');
        return readyInterrupt(req,res);
      }
      try{
        const input=JSON.parse((await readBody(req,1024)).toString());
        if(typeof input.replyId!=='string'||!Number.isInteger(input.playedMs)||input.playedMs<0||input.playedMs>40000)return reply(res,400,'Interrupção inválida.');
        if(!headOutput||input.replyId!==headOutput.id)return reply(res,409,'Resposta já substituída.');
        if(!headOutput.interrupted){
          headOutput.interrupted=true;metrics.interruptions++;
          // No reliable word timestamps: remove the complete unplayed answer,
          // retaining only the fact of interruption and the original user turn.
          const last=history.at(-1);
          if(last?.role==='assistant'&&last.content===headOutput.text)last.content='[A pessoa interrompeu esta resposta durante a reprodução. Não presuma que ouviu a resposta completa. Ações já realizadas não foram desfeitas; não as repita automaticamente.]';
          headOutput.control.abort('head_interrupt');
          void injected.bodyConversation?.interrupt().catch(()=>{});
        }
        return reply(res,200,'Interrompido.');
      }catch{return reply(res,400,'Interrupção inválida.');}
    }
    if (req.url === '/v1/device/status') {
      if (req.method === 'GET') return reply(res, 200, JSON.stringify({ device: deviceStatus }), 'application/json');
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return reply(res, 415, 'Use JSON para o estado da cabeça.');
      try {
        const input=JSON.parse((await readBody(req, 2048)).toString('utf8'));
        if(!['C3-VOZ-WIFI-01','C3-VOZ-WIFI-02','C3-VOZ-WIFI-03','C3-VOZ-WIFI-04','C3-VOZ-WIFI-05','C3-VOZ-WIFI-06','C3-VOZ-WIFI-07','C3-VOZ-WIFI-08','C3-VOZ-WIFI-09'].includes(input.firmware)||!['connecting','ready','listening','thinking','speaking','error','mac-offline','preparing'].includes(input.state))return reply(res,400,'Estado da cabeça inválido.');
        const status={firmware:input.firmware,state:input.state,receivedAt:new Date().toISOString()};
        for(const key of ['uptime','turns','replies','rssi','wakeups','wake_blocks','wake_rms','conversation_turns','capture_ms','capture_noise','capture_threshold','stream_first_ms','stream_end_ms','stream_bytes','stream_underruns','interruptions','barge_mic','barge_clean','barge_ref','barge_noise','barge_frames','barge_drops','display_idle_ms'])if(Number.isFinite(input[key]))status[key]=input[key];
        for(const key of ['wake_ready','wake_listening','conversation_active','speech_detected','barge_ready','display_sleeping'])if(typeof input[key]==='boolean')status[key]=input[key];
        if(['none','button','wakeword','followup','interruption'].includes(input.trigger))status.trigger=input.trigger;
        if(typeof input.wake_error==='string'&&/^[a-zA-Z0-9_-]{0,64}$/.test(input.wake_error))status.wake_error=input.wake_error;
        if(typeof input.ip==='string'&&/^\d{1,3}(\.\d{1,3}){3}$/.test(input.ip))status.ip=input.ip;
        if(typeof input.error==='string'&&/^[a-zA-Z0-9_-]{0,64}$/.test(input.error))status.error=input.error;
        if(['C3-VOZ-WIFI-06','C3-VOZ-WIFI-07','C3-VOZ-WIFI-08','C3-VOZ-WIFI-09'].includes(input.firmware)&&typeof input.conversation_active==='boolean')deviceConversationUntil=input.conversation_active?Date.now()+90000:0;
        if(typeof input.build==='string'&&/^C3-VOZ-WIFI-[0-9]{2}$/.test(input.build))status.build=input.build;
        for(const key of ['stream_headers_ms','stream_first_wire_ms'])if(Number.isFinite(input[key])&&input[key]>=0&&input[key]<=3600000)status[key]=input[key];
        if(Number.isInteger(input.volume_percent)&&input.volume_percent>=0&&input.volume_percent<=100)status.volume_percent=input.volume_percent;
        if(typeof input.end_reason==='string'&&/^[a-z_]{0,32}$/.test(input.end_reason))status.end_reason=input.end_reason;
        deviceStatus=status;return reply(res,200,'OK');
      }catch{return reply(res,400,'Estado da cabeça inválido.');}
    }
    const streaming=req.url==='/v1/voice-stream';
    const voice = req.url === '/v1/voice'||streaming;
    const uploadProfile=req.headers['x-aia-upload'];
    if(uploadProfile!==undefined&&(!streaming||uploadProfile!==PROGRESSIVE_UPLOAD_PROFILE))return reply(res,400,'Protocolo de envio desconhecido.');
    const profile=req.headers['x-c3-playback'];
    const conversation=req.headers['x-aia-conversation'];
    if(voice&&conversation&&conversation!==HEAD_CONVERSATION_PROTOCOL)return reply(res,400,'Protocolo de conversa desconhecido.');
    const continuous=voice&&conversation===HEAD_CONVERSATION_PROTOCOL;
    let endConversation=false;
    if(streaming&&(!continuous||profile!==STREAM_PROFILE))return reply(res,400,'Use o protocolo de voz progressiva.');
    if(voice&&profile&&profile!==(streaming?STREAM_PROFILE:'speaker-v1'))return reply(res,400,'Perfil de áudio desconhecido.');
    const voiceReply=pcm=>reply(res,200,profile==='speaker-v1'?prepareSpeakerPCM(pcm):pcm,'audio/pcm',{...metadata(),...(continuous?{'X-AIA-Session':endConversation?'end':'continue','X-AIA-Continue':endConversation?'0':'1'}:{}),...(profile==='speaker-v1'?{'X-C3-Playback':'speaker-v1'}:{})});
    const known = ['/v1/text', '/v1/voice','/v1/voice-stream', '/v1/reset', '/v1/notes/clear'];
    if (req.method !== 'POST' || !known.includes(req.url)) return reply(res, 404, 'Rota não encontrada.');
    if (headActive()&&!voice)return reply(res,409,'Conversa da cabeça em andamento. Encerre a sessão primeiro.');
    if (busy||labOwner) return reply(res, 409, labOwner?'Laboratório de conversa em uso. Pause a sessão primeiro.':'C3 está respondendo. Aguarde.');
    if (req.url === '/v1/reset') { history = []; companion.setActive(null); return reply(res, 200, 'Conversa reiniciada. Anotações preservadas.'); }
    if (req.url === '/v1/notes/clear') { try { const p=companion.requireProfile();store.update(s=>{const owner=s.profiles.find(x=>x.id===p.id);owner.items=owner.items.filter(i=>i.kind!=='note');}); return reply(res, 200, 'Anotações apagadas.'); } catch { return reply(res, 500, 'Não foi possível apagar as anotações.'); } }
    const type = (req.headers['content-type'] || '').split(';')[0];
    const inputProfile=req.headers['x-aia-input-audio'];
    const compactInput=inputProfile===COMPACT_INPUT_PROFILE;
    if(inputProfile!==undefined&&(!voice||(!compactInput&&inputProfile!=='pcm24-v1')))return reply(res,400,'Perfil de entrada desconhecido.');
    if(compactInput&&(!streaming||uploadProfile!==PROGRESSIVE_UPLOAD_PROFILE))return reply(res,400,'Use o protocolo de entrada compacta progressiva.');
    if (type !== (voice ? compactInput?COMPACT_INPUT_TYPE:'audio/pcm' : 'text/plain')) return reply(res, 415, 'Formato de entrada incorreto.');
    const decodedLimit = voice ? (continuous?HEAD_CAPTURE_BYTES:MAX_INPUT_BYTES) : 8000;
    const limit = compactInput?maxWireBytes(decodedLimit):decodedLimit;
    if (Number(req.headers['content-length']) > limit) return reply(res, 413, 'Entrada muito grande.');
    busy = true;headConversation=continuous;headInterruptible=continuous&&req.headers['x-aia-interrupt']==='duplex-v1';
    const requestStarted=Date.now();
    if(continuous)deviceConversationUntil=Date.now()+90000;
    const control = new AbortController();
    let completeRequest;const completed=new Promise(resolve=>{completeRequest=resolve;});
    activeRequest=control;
    const timeout = setTimeout(() => control.abort(), streaming?90000:55000);
    const disconnect = () => { if (!res.writableEnded) control.abort(); };
    res.on('close', disconnect);
    let actionStarted = false, stage='receive', preparedSpeech=null;
    try {
      let body = await readBody(req, limit, {signal:control.signal,
        timeoutMs:voice?VOICE_INPUT_TIMEOUT_MS:DEFAULT_INPUT_TIMEOUT_MS});
      if (control.signal.aborted) throw new Error('Solicitação cancelada.');
      // No PCM or STT is exposed until every block and final trailer passed.
      // Receiving a partial compressed body never triggers a fallback/replay.
      const inputWireBytes=body.length,decodeStarted=performance.now();
      if(compactInput){try{body=decodeCompact(body,{maxPcmBytes:decodedLimit});}catch{return reply(res,400,'Áudio compacto incompleto ou inválido.');}}
      const inputDecodeMs=performance.now()-decodeStarted;
      if (voice) {
        try { validatePCM(body,decodedLimit); }
        catch (e) { return reply(res, 400, e.message); }
      }
      if (voice && config.provider === 'mock') {
        if(streaming)return await writeVoiceStream(res,async emit=>{await emit(testTone());return{};},{...metadata(),'X-AIA-Session':'continue'},control.signal);
        return voiceReply(testTone());
      }
      if(streaming&&prepare){stage='prepare_speech';preparedSpeech=await prepare(config,control.signal);}
      const transcribeStarted=Date.now(),transcribeClock=performance.now();stage=voice?'transcribe':'answer';
      const text = voice ? await hear(body, config, control.signal) : body.toString('utf8').trim();
      if (!text || text.length > 2000) return reply(res, 400, 'Use uma mensagem de 1 a 2.000 caracteres.');
      const started=Date.now(),answerClock=performance.now();stage='answer';
      endConversation=continuous&&isPauseCommand(text);
      if(endConversation){companion.pending=null;deviceConversationUntil=0;}
      const answer=endConversation?'Tudo bem. Para conversar de novo, diga Olá, AIA.':await answerText(text,control.signal);metrics.turns++;metrics.lastLatencyMs=Date.now()-started;
      if (control.signal.aborted) throw new Error('Solicitação cancelada.');
      if (voice) {
        const synthesizeStarted=Date.now(),synthesizeClock=performance.now();stage='speech';
        if(streaming){
          headOutput={id:randomUUID(),text:answer,control,completed,interrupted:false};
          const sent=await writeVoiceStream(res,emit=>preparedSpeech?preparedSpeech.stream(answer,emit):sayStream(answer,config,control.signal,emit),
            {...metadata(),'X-AIA-Session':endConversation?'end':'continue','X-AIA-Reply':headOutput.id},control.signal,
            {keepAlive:continuous&&req.httpVersion==='1.1'&&req.headers['x-aia-connection']==='keep-alive-v1'&&!String(req.headers.connection||'').toLowerCase().split(',').map(x=>x.trim()).includes('close')&&!endConversation,
              timing:{transcribeMs:answerClock-transcribeClock,answerMs:synthesizeClock-answerClock,ttsStartedAt:synthesizeClock}});
          const finished=Date.now();
          metrics.lastVoiceTiming={receiveMs:transcribeStarted-requestStarted,
            transcribeMs:started-transcribeStarted,answerMs:synthesizeStarted-started,
            synthesizeMs:sent.generated.generatedMs,firstAudioMs:sent.generated.firstAudioMs,
            firstPacketMs:sent.firstPacketAt-requestStarted,totalMs:finished-requestStarted,
            inputAudioMs:Math.round(body.length/48),outputAudioMs:Math.round(sent.bytes/48),streamed:true,
            ...(compactInput?{inputAudioProfile:COMPACT_INPUT_PROFILE,inputWireBytes,inputPcmBytes:body.length,inputDecodeMs}:{}),
            ...(sent.generated.preparation?{speechPreparation:sent.generated.preparation}:{})};
          timingWindow.add(metrics.lastVoiceTiming);metrics.timing=timingWindow.summary();
          return;
        }
        const pcm = await say(answer, config, control.signal);
        const finished=Date.now();
        // Duration counters only: no audio, transcript, or credentials in metrics.
        metrics.lastVoiceTiming={receiveMs:transcribeStarted-requestStarted,
          transcribeMs:started-transcribeStarted,answerMs:synthesizeStarted-started,
          synthesizeMs:finished-synthesizeStarted,totalMs:finished-requestStarted,
          inputAudioMs:Math.round(body.length/48),outputAudioMs:Math.round(pcm.length/48)};
        timingWindow.add(metrics.lastVoiceTiming);metrics.timing=timingWindow.summary();
        return voiceReply(pcm);
      }
      reply(res, 200, answer,'text/plain; charset=utf-8',metadata());
    } catch (e) {
      // A fresh capture may continue only when transcription failed before
      // the answer or any tools could run. Preserve the legacy 502 response.
      const retryCapture=stage==='transcribe'&&!control.signal.aborted&&e?.message==='Não entendi o áudio. Tente novamente.';
      if(control.signal.reason!=='head_interrupt'){
        metrics.errors++;
        const message=String(e?.message||'');
        const match=message.match(/\(HTTP (\d{3})\)/);
        metrics.lastFailure={stage,elapsedMs:Date.now()-requestStarted,
          code:message==='Não entendi o áudio. Tente novamente.'?'empty_transcription':control.signal.aborted?'cancelled':match?'provider_http':'processing',
          status:match?Number(match[1]):null};
      }
      // Do not log keys, recordings, transcripts or provider response bodies.
      if (!res.destroyed && !res.writableEnded) reply(res, 502, `${e.message || 'Falha na comunicação.'}${actionStarted ? ' Uma anotação pode ter sido salva; consulte antes de repetir.' : ''}`,undefined,retryCapture?{'X-AIA-Error':'empty_transcription'}:{});
    } finally {
      try{preparedSpeech?.dispose();}
      finally{
        clearTimeout(timeout); res.removeListener('close', disconnect); busy = false;headConversation=false;headInterruptible=false;if(activeRequest===control)activeRequest=null;
        completeRequest();
      }
    }
  });
  let labWork=Promise.resolve();
  server.aia={companion,display,integrations,tools,metrics,device:()=>deviceStatus,busy:()=>busy||!!labOwner||headActive(),
    noticePreparation:()=>headNotices.state(),
    handoffReady:()=>!busy&&(!labOwner||labBoundary),
    replaceable:()=>!busy&&(!labOwner||labBoundary)&&!history.length&&!companion.activeId&&!companion.pending&&!companion.games.state,
    cancelTransport(){activeRequest?.abort('session_fenced');headOutput?.control.abort('session_fenced');deviceConversationUntil=0;},
    deviceConversationActive:headActive,
    labActive:()=>!!labOwner,
    acquireLab(owner){if(busy||labOwner||headActive())throw new Error('AIA está em uso. Termine a outra conversa primeiro.');labOwner=owner;labBoundary=false;},
    labPhase(owner,phase){if(labOwner===owner)labBoundary=phase==='listening';},
    labNotice(owner){
      if(labOwner!==owner||busy||companion.pending||companion.notice||companion.games.state||!companion.profile()||Date.now()-companion.lastActivity>30*60_000)return null;
      companion.scheduler.tick();const event=companion.scheduler.claim(companion.activeId);if(!event)return null;
      companion.notice=event.job.kind==='printer'?null:event.job;const p=companion.profile(),text=event.job.kind==='printer'?`${p.name}, ${printerNoticeText(event.job,config.timezone)}`:event.job.kind==='reading'?`${p.name}, chegou o horário de ${event.job.label}. Você já fez sua leitura?`:`${p.name}, ${event.job.label}. Diga feito, pular ou adiar dez minutos.`;
      history=[...history,{role:'assistant',content:text}].slice(-12);return {deliveryId:event.id,text};
    },
    labNoticeAck(owner,deliveryId,played){if(labOwner===owner)companion.scheduler.acknowledge(deliveryId,played);},
    async releaseLab(owner){await labWork.catch(()=>{});if(labOwner===owner){labOwner=null;labBoundary=false;}},
    labInterrupted(owner,answer){
      if(labOwner!==owner||!answer)return;
      void injected.bodyConversation?.interrupt().catch(()=>{});
      const last=history.at(-1);
      if(last?.role==='assistant'&&last.content===answer)last.content+=' [Reprodução interrompida; a pessoa pode não ter ouvido esta resposta completa.]';
    },
    labText(owner,text,signal){
      if(labOwner!==owner)return Promise.reject(new Error('Sessão do laboratório encerrada.'));
      labWork=labWork.catch(()=>{}).then(async()=>{
        signal.throwIfAborted();if(labOwner!==owner)throw new Error('Sessão encerrada.');
        busy=true;const started=Date.now();
        try{const answer=await answerText(text,signal);metrics.turns++;metrics.lastLatencyMs=Date.now()-started;return answer;}
        finally{busy=false;}
      });return labWork;
    },
    async text(text,signal){if(busy||labOwner||headActive())throw new Error('AIA está em uso. Pause o laboratório para usar o chat de texto.');busy=true;try{return await answerText(text,signal?AbortSignal.any([signal,AbortSignal.timeout(55000)]):AbortSignal.timeout(55000));}finally{busy=false;}}
  };
  server.on('close',()=>{clearInterval(tick);maintenanceAbort.abort();headNotices.close();});
  server.keepAliveTimeout = 35000;
  // Node's parser needs the longest permitted body deadline. Authenticated
  // voice gets 65s with or without progressive negotiation: the installed
  // buffered head already takes >15s to upload some valid recordings. Node's
  // former 15s parser timeout was checked periodically, not a strict deadline.
  // Other bodies retain a strict 15s read deadline.
  server.requestTimeout = VOICE_INPUT_TIMEOUT_MS; server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig();
    const lock=acquireDataLock(config.dataDir);let server;try{server=buildServer(config);}catch(e){lock.release();throw e;}
    server.on('error', () => { void shutdown();console.error('Não foi possível abrir a porta do C3. Confira se já existe outra instância.'); process.exitCode = 1; });
    const panel=buildPanel(config,server.aia);panel.on('error',()=>console.error('Painel local indisponível: a porta pode estar ocupada.'));panel.listen(8791,'127.0.0.1');
    let closing=false;const shutdown=()=>{if(closing)return;closing=true;panel.stopLab();panel.close();panel.closeAllConnections();server.aia.cancelTransport();server.close(()=>lock.release());server.closeAllConnections();};process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
    server.listen(config.port, config.host, () => {
      console.log(`AIA — projeto C3 v01 em ${config.host}:${config.port} — modo ${config.provider}.`);
      console.log('Voz gerada por IA. No modo mock, o áudio retorna apenas um bip de teste.');
      console.log('Em outro Terminal, execute npm run chat. Ctrl+C encerra.');
    });
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
