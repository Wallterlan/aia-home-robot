import {timingSafeEqual,randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {LabSession} from './lab.mjs';

const PREFIX='/v2/raspberry/';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const same=(a,b)=>{if(typeof a!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const pick=(value,keys)=>Object.fromEntries(keys.filter(k=>value?.[k]!==undefined).map(k=>[k,value[k]]));
const send=(res,status,value)=>{if(res.destroyed||res.writableEnded)return;const bytes=Buffer.from(JSON.stringify(value));res.writeHead(status,{'Content-Type':'application/json','Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(bytes);};
class RequestError extends Error {constructor(code,status=400){super(code);this.code=code;this.status=status;}}

async function readJSON(req,{limit=8192,timeout=10000}={}){
  if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new RequestError('json_required',415);
  if(Number(req.headers['content-length'])>limit)throw new RequestError('body_too_large',413);
  return new Promise((resolve,reject)=>{
    const chunks=[];let size=0,done=false;
    const cleanup=()=>{clearTimeout(timer);req.off('data',data);req.off('end',end);req.off('error',error);req.off('aborted',aborted);};
    const fail=reason=>{if(done)return;done=true;cleanup();req.pause();reject(reason);};
    const data=chunk=>{size+=chunk.length;if(size>limit)return fail(new RequestError('body_too_large',413));chunks.push(chunk);};
    const error=()=>fail(new RequestError('body_interrupted'));
    const aborted=()=>fail(new RequestError('body_interrupted'));
    const end=()=>{if(done)return;done=true;cleanup();try{resolve(JSON.parse(Buffer.concat(chunks)));}catch{reject(new RequestError('invalid_json'));}};
    const timer=setTimeout(()=>fail(new RequestError('body_timeout',408)),timeout);timer.unref?.();
    req.on('data',data);req.once('end',end);req.once('error',error);req.once('aborted',aborted);
  });
}

function raspberryConnections(app,profileId){
  const raw=app.integrations.status(),email={};
  for(const provider of ['gmail','outlook']){const e=raw.email?.[provider];email[provider]={connected:e?.connected===true&&e.ownerProfileId===profileId,needsAuthorization:e?.ownerProfileId===profileId&&e?.needsAuthorization===true};}
  return {email,...Object.fromEntries(['weather','search','bible','music','printer','calendar'].filter(k=>typeof raw[k]==='string').map(k=>[k,raw[k]]))};
}

// The Pi owns its Companion/history/selection cache. Its explicit binding is a
// capability restriction, never inferred from a name or the number of accounts.
export function restrictProfile(app,profileId){
  const c=app.companion,original={setActive:c.setActive.bind(c),namedProfile:c.namedProfile.bind(c),stageProfile:c.stageProfile.bind(c),propose:c.propose.bind(c),context:c.context.bind(c),execute:c.execute.bind(c)};
  const owner=()=>c.store.snapshot().profiles.find(p=>p.id===profileId&&p.role==='adult')||null;
  const requireOwner=()=>{const p=owner();if(!p)throw new RequestError('profile_binding_unavailable',403);return p;};
  c.setActive=id=>{if(id!==null&&(id!==profileId||!owner()))throw new RequestError('profile_not_bound',403);return original.setActive(id);};
  c.namedProfile=name=>{const p=original.namedProfile(name);return p?.id===profileId&&p.role==='adult'?p:null;};
  c.stageProfile=(name,role,options)=>{requireOwner();if(!c.namedProfile(name))throw new RequestError('profile_not_bound',403);return original.stageProfile(name,role,{...options,existingOnly:true});};
  c.propose=(kind,data,question)=>{requireOwner();if(kind==='profile'&&data?.existingId!==profileId)throw new RequestError('profile_not_bound',403);return original.propose(kind,data,question);};
  c.context=()=>{const bound=requireOwner();return {...original.context(),available_profiles:[pick(bound,['name','role'])],integrations:raspberryConnections(app,bound.id)};};
  c.execute=async(name,args,signal)=>{requireOwner();signal?.throwIfAborted();const result=await original.execute(name,args,signal);signal?.throwIfAborted();requireOwner();return result;};
  if(owner())c.setActive(profileId);
  return {owner,requireOwner,select(){requireOwner();c.setActive(profileId);},leave(){c.setActive(null);}};
}

export function raspberryView(app,binding){
  const bound=binding.requireOwner(),c=app.companion,s=c.store.snapshot(),active=c.activeId===bound.id;
  const profile=active?pick(bound,['id','name','role','policy','items','memories','createdAt']):null;
  const connections=raspberryConnections(app,bound.id);
  return {ok:true,version:'raspberry-v1',activeId:profile?.id||null,boundProfile:pick(bound,['id','name','role']),
    state:{profiles:profile?[profile]:[],jobs:active?s.jobs.filter(j=>j.profileId===bound.id).map(j=>pick(j,['id','profileId','kind','label','dueAt','state','createdAt','routineId','reason'])):[],
      routines:active?s.routines.filter(r=>r.profileId===bound.id).map(r=>pick(r,['id','profileId','label','at','days','kind','readingId','enabled'])):[],
      settings:{...pick(s.settings,['quietStart','quietEnd','autoReadOnSilence','maxVoiceTurns','personality']),readings:(s.settings.readings||[]).map(r=>pick(r,['id','reference','translation','source']))},pet:pick(s.pet,['energy','joy','level','interactions','achievements','updatedAt'])},
    screen:app.display.screen,connections,busy:app.busy(),labActive:app.labActive()};
}

export function attachRaspberryTransport(server,{token,profileId,musicPlayerId=null},runtime,{Session=LabSession,sessionOptions={},bodyTimeout=10000,turnTimeout=55000,musicRelay=null,music=null,musicPrepareTimeout=90000}={}){
  if(typeof token!=='string'||token.length<32||typeof profileId!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(profileId))throw Error('raspberry_binding_required');
  if(musicPlayerId!==null&&!uuid(musicPlayerId))throw Error('invalid_raspberry_music_binding');
  const app=runtime.aia,binding=restrictProfile(app,profileId),pending=new Set(),failedPreparations=new WeakSet();
  const wss=new WebSocketServer({noServer:true,maxPayload:20000,perMessageDeflate:false});let session=null,closed=false,preparedPlayerId=musicPlayerId,preparation=null;
  const authorized=req=>req.headers.origin===undefined&&same(req.headers.authorization,'Bearer '+token);
  const ensure=()=>{if(closed)throw new RequestError('service_closing',503);if(app.companion.store.fault)throw new RequestError('storage_unavailable',503);return binding.requireOwner();};
  const guard=()=>{try{ensure();return true;}catch{return false;}};
  const cancelPreparation=reason=>preparation?.finish(new Error(reason||'Preparação de música cancelada.'));
  const disconnect=reason=>{for(const control of pending)control.abort(reason);cancelPreparation(reason);session?.close(reason);};
  const guardTimer=setInterval(()=>{if(!guard()){disconnect('O perfil vinculado não está mais disponível.');if(app.companion.activeId)binding.leave();}},250);guardTimer.unref();
  const ownsPlayer=id=>!!id&&musicRelay?.owner===id&&musicRelay.status().connected;
  const hasPiPlayer=()=>ownsPlayer(preparedPlayerId);
  const preparePlayer=signal=>{
    signal?.throwIfAborted();ensure();
    if(hasPiPlayer())return Promise.resolve(preparedPlayerId);
    const current=session;
    if(!current||!current.ready||current.closed||current.closing)throw Error('Abra a conversa ou o menu de música no Raspberry para conectar o player.');
    if(preparation)throw Error('A música já está sendo preparada. Aguarde e peça novamente.');
    const timeoutMs=Math.min(90000,Math.max(1000,musicPrepareTimeout));
    const resume=current.beginMusicPreparation?.(signal,timeoutMs)||(()=>{});
    return new Promise((resolve,reject)=>{
      const id=randomUUID(),expiresAt=Date.now()+timeoutMs;let timer,watch,done=false;
      const abort=()=>finish(signal?.reason instanceof Error?signal.reason:new Error('Preparação de música cancelada.'));
      const finish=(error,playerId)=>{if(done)return;done=true;clearTimeout(timer);clearInterval(watch);signal?.removeEventListener('abort',abort);resume();if(preparation?.id===id)preparation=null;if(error){if(signal)failedPreparations.add(signal);if(current===session&&!current.closed&&!current.closing)current.send({type:'music_prepare_cancel',id});reject(error);}else{preparedPlayerId=playerId;resolve(playerId);}if(current===session&&!current.closed&&!current.closing&&current.phase==='thinking'&&!signal?.aborted)current.send({type:'state',state:'thinking'});};
      const check=()=>{if(!guard()||current!==session||current.closed||current.closing)return finish(new Error('Preparação de música cancelada.'));if(signal?.aborted)return abort();if(Date.now()>=expiresAt)return finish(new Error('O player do Raspberry não confirmou a conexão a tempo. Confira o YouTube Music e peça novamente.'));if(preparation?.playerId&&ownsPlayer(preparation.playerId))finish(null,preparation.playerId);};
      preparation={id,session:current,playerId:null,finish,check};
      timer=setTimeout(()=>finish(new Error('O player do Raspberry não confirmou a conexão a tempo. Confira o YouTube Music e peça novamente.')),timeoutMs);timer.unref();
      watch=setInterval(check,50);watch.unref();signal?.addEventListener('abort',abort,{once:true});
      current.send({type:'state',state:'thinking',detail:'Preparando o player de música'});
      current.send({type:'music_prepare',id,timeoutMs});if(signal?.aborted)abort();
    });
  };
  const musicPrepared=(current,event)=>{
    if(event.type!=='music_prepared')return false;
    const p=preparation;
    if(!p||p.session!==current||p.id!==event.id)return true;
    if(Object.keys(event).some(k=>!['type','id','ok','playerId'].includes(k))||!uuid(event.id)||typeof event.ok!=='boolean'||event.ok&&!uuid(event.playerId))return true;
    if(!event.ok){p.finish(new Error('Não consegui abrir o player no Raspberry. Confira o menu de música.'));return true;}
    if(musicPlayerId&&event.playerId!==musicPlayerId){p.finish(new Error('O player informado não corresponde ao Raspberry vinculado. Confira a configuração da música.'));return true;}
    // A helper opening Chromium is not proof that its extension owns the relay.
    // Poll/lease must match this exact Pi player before any command is queued.
    p.playerId=event.playerId;p.check();return true;
  };
  app.integrations.musicConnection=hasPiPlayer;
  app.integrations.music=async(action,query,signal)=>{
    ensure();signal?.throwIfAborted();
    if(['resume','continue','retomar','retome','continuar','unpause'].includes(action)){action='play';query=null;}
    if(!['status','play','pause','next','search'].includes(action))throw Error('Use play, pause, next, search ou status.');
    if(!['status','pause'].includes(action)&&signal&&failedPreparations.has(signal))throw Error('A preparação deste pedido terminou sem tocar. Faça um novo pedido se quiser tentar novamente.');
    if(!musicRelay||!music)throw Error('O player de música ainda não está configurado na central.');
    if(action==='status')return hasPiPlayer()?music(action,query,signal):{ok:true,status:'needs_browser_extension',state:null};
    if(action==='pause'&&!hasPiPlayer())return {ok:true,alreadyInactive:true};
    const playerId=action==='pause'?preparedPlayerId:await preparePlayer(signal);
    signal?.throwIfAborted();ensure();
    if(!ownsPlayer(playerId))throw Error('A conexão do player mudou. Abra o menu de música no Raspberry e peça novamente.');
    // No await between the final owner check and the existing synchronous queue
    // insertion. A later relay owner change drops pending commands as before.
    const result=await music(action,query,signal);signal?.throwIfAborted();ensure();return result;
  };
  async function handle(req,res){
    if(!req.url.startsWith(PREFIX))return false;
    if(!authorized(req)){send(res,401,{error:'unauthorized'});return true;}
    try{
      ensure();
      if(req.url===PREFIX+'state'&&req.method==='GET'){send(res,200,raspberryView(app,binding));return true;}
      if(req.url===PREFIX+'frame'&&req.method==='GET'){const bytes=app.display.frame||Buffer.alloc(0);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'}).end(bytes);return true;}
      if(req.method!=='POST'||![PREFIX+'profile',PREFIX+'text',PREFIX+'music'].includes(req.url))throw new RequestError('unknown_route',404);
      if(app.busy()&&req.url!==PREFIX+'music')throw new RequestError('raspberry_busy',409);
      const input=await readJSON(req,{limit:8192,timeout:bodyTimeout});ensure();
      if(!input||typeof input!=='object'||Array.isArray(input))throw new RequestError('invalid_json');
      if(app.busy()&&req.url!==PREFIX+'music')throw new RequestError('raspberry_busy',409);
      if(req.url===PREFIX+'music'){
        if(Object.keys(input).some(k=>k!=='action')||input.action!=='pause')throw new RequestError('pause_only');
        const control=new AbortController();pending.add(control);const abort=()=>{if(!res.writableEnded)control.abort('client_closed');};req.once('aborted',abort);res.once('close',abort);
        const timer=setTimeout(()=>control.abort(new RequestError('music_timeout',408)),8000);timer.unref();
        try{const result=await app.integrations.music('pause',null,control.signal);control.signal.throwIfAborted();ensure();send(res,200,{ok:result.ok===true,...result.ok?{}:{error:'music_not_confirmed'}});}
        finally{clearTimeout(timer);req.off('aborted',abort);res.off('close',abort);pending.delete(control);}return true;
      }
      if(req.url===PREFIX+'profile'){
        if(Object.keys(input).some(k=>!['action','id'].includes(k))||!['select','leave'].includes(input.action)||input.id!==undefined&&input.id!==profileId)throw new RequestError('profile_not_bound',403);
        input.action==='select'?binding.select():binding.leave();send(res,200,{ok:true,activeId:app.companion.activeId});return true;
      }
      if(Object.keys(input).some(k=>k!=='text')||typeof input.text!=='string'||!input.text.trim()||input.text.length>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(input.text))throw new RequestError('invalid_text');
      const control=new AbortController();pending.add(control);const abort=()=>{if(!res.writableEnded)control.abort('client_closed');};
      req.once('aborted',abort);res.once('close',abort);const timer=setTimeout(()=>control.abort(new RequestError('text_timeout',408)),turnTimeout);timer.unref();
      try{const text=await app.text(input.text.trim(),control.signal);control.signal.throwIfAborted();ensure();send(res,200,{ok:true,text});}
      finally{clearTimeout(timer);req.off('aborted',abort);res.off('close',abort);pending.delete(control);}
    }catch(e){if(!req.complete&&!res.destroyed){res.setHeader('Connection','close');res.once('finish',()=>req.destroy());}send(res,e.status|| (e.name==='AbortError'||e.name==='TimeoutError'?408:400),{error:e.code||'request_not_completed'});}
    return true;
  }
  const upgrade=(req,socket,head)=>{
    const deny=code=>socket.end(`HTTP/1.1 ${code} Denied\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if(req.url!==PREFIX+'socket')return deny(404);
    if(!authorized(req))return deny(401);
    if(!guard())return deny(403);
    if(session||app.busy())return deny(409);
    wss.handleUpgrade(req,socket,head,client=>{
      class BoundSession extends Session {
        send(event){if(!this.closing&&!guard())return this.close('O perfil vinculado não está mais disponível.');super.send(event);}
        fromClient(data,binary){if(!guard())return this.close('O perfil vinculado não está mais disponível.');if(!binary){try{if(musicPrepared(this,JSON.parse(data.toString())))return;}catch{}}super.fromClient(data,binary);}
        fromAPI(event){if(!guard())return this.close('O perfil vinculado não está mais disponível.');super.fromAPI(event);}
        close(reason){if(this.closing)return;this.closing=true;if(preparation?.session===this)cancelPreparation(reason);super.close(reason);if(session===this)session=null;}
      }
      try{session=new BoundSession(client,runtime.raspberryConfig,app,{...sessionOptions,musicPreparationMs:90000});client.once('close',()=>{if(session?.client===client)session=null;});}
      catch{client.close(1011,'Conversa indisponível');}
    });
  };
  server.on('upgrade',upgrade);
  const close=()=>{if(closed)return;closed=true;clearInterval(guardTimer);disconnect('Central encerrada.');server.off('upgrade',upgrade);for(const client of wss.clients)client.terminate();wss.close();runtime.aia.cancelTransport();runtime.emit('close');};
  server.once('close',close);
  return {handle,close,app,binding,pending,busy:()=>app.busy(),active:()=>!!session};
}
