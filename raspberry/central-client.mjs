import {readFileSync, lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import WebSocket from 'ws';

export const CENTRAL_ORIGIN = process.env.AIA_CENTRAL_ORIGIN || 'https://aia.example.invalid';
const ROUTES = new Set(['state','text','profile','frame','music']);
const JSON_LIMIT = 2 * 1024 * 1024;
const STATES = new Set(['connecting','listening','hearing','transcribing','thinking','speaking','paused']);
const safeText = (v, max) => typeof v === 'string' && v.length <= max;
const turnNumber = v => Number.isSafeInteger(v) && v >= 0;
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);

// This capability never accepts a path, command, argument or token from the
// model/browser. The helper only starts the fixed, separately paired player.
export async function prepareMusicPlayer(signal, {execute=execFile,timeoutMs=15000}={}) {
  if(signal?.aborted)return {ok:false};
  try {
    const output=await new Promise((resolve,reject)=>execute('/usr/bin/python3',
      [join(homedir(), '.local/share/aia-youtube-music-v27/control.py'),'open'],
      {shell:false,encoding:'utf8',maxBuffer:4096,timeout:Math.min(15000,Math.max(1000,timeoutMs)),signal},
      (error,stdout)=>error?reject(error):resolve(stdout)));
    if(signal?.aborted||typeof output!=='string'||Buffer.byteLength(output)>4096)return {ok:false};
    const value=JSON.parse(output);
    return value?.ok===true&&uuid(value.playerId)?{ok:true,playerId:value.playerId}:{ok:false};
  }catch{return {ok:false};}
}

export function validateCentralConnection(value, {allowLoopback=false}={}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Configuração da central inválida.');
  let url; try {url = new URL(value.baseUrl);} catch {throw Error('Endereço da central inválido.');}
  const loopback = allowLoopback && url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if ((!loopback && url.origin !== CENTRAL_ORIGIN) || url.username || url.password || !['','/'].includes(url.pathname) || url.search || url.hash)
    throw Error('Use a central HTTPS autorizada da AIA.');
  if (typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{32,512}$/.test(value.token)) throw Error('Acesso do Raspberry inválido.');
  return {baseUrl:url.origin, token:value.token};
}

// Missing explicit configuration preserves the legacy local app. A configured
// but missing/unsafe file fails closed; it never silently falls back to it.
export function readCentralConnection(file=process.env.AIA_CENTRAL_CLIENT_FILE) {
  if (!file) return null;
  if (file === '~/.config/aia/central-client.json') file=join(homedir(),'.config/aia/central-client.json');
  const stat=lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || (stat.mode & 0o077) || (typeof process.getuid==='function' && stat.uid!==process.getuid()))
    throw Error('O acesso da central precisa de um arquivo privado do usuário.');
  return validateCentralConnection(JSON.parse(readFileSync(file,'utf8')));
}

function centralError(status) {
  if (status === 401 || status === 403) return Error('O acesso deste Raspberry à central precisa ser conferido.');
  if (status === 409) return Error('A conversa do Raspberry já está em uso. Pause e tente novamente.');
  if (status === 408 || status === 504) return Error('A central demorou. Confira o resultado antes de repetir o pedido.');
  return Error('Não consegui concluir na central. Se pediu uma alteração, confira o resultado antes de repetir.');
}

async function readLimited(response, max) {
  const length=response.headers.get('content-length');
  if (length!==null && (!/^\d+$/.test(length) || Number(length)>max)) {await response.body?.cancel();throw Error('Resposta da central fora do limite.');}
  const parts=[];let size=0;
  if (!response.body) return Buffer.alloc(0);
  const reader=response.body.getReader();
  try {
    while (true) {const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('Resposta da central fora do limite.');}parts.push(Buffer.from(value));}
  } finally {reader.releaseLock();}
  return Buffer.concat(parts,size);
}

export class CentralClient {
  constructor(connection, {fetcher=fetch, Socket=WebSocket, allowLoopback=false}={}) {
    this.connection=validateCentralConnection(connection,{allowLoopback});this.fetch=fetcher;this.Socket=Socket;
  }
  async request(route, input, {signal, binary=false}={}) {
    if(!ROUTES.has(route))throw Error('Ação da central indisponível.');
    const timeout=AbortSignal.timeout(route==='text'?55000:route==='music'?9000:8000);
    const combined=signal?AbortSignal.any([signal,timeout]):timeout;
    const body=input===undefined?undefined:JSON.stringify(input);
    if(body && Buffer.byteLength(body)>8192)throw Error('Pedido muito grande.');
    let response;
    try {response=await this.fetch(`${this.connection.baseUrl}/v2/raspberry/${route}`,{
      method:body===undefined?'GET':'POST',redirect:'error',signal:combined,
      headers:{Authorization:`Bearer ${this.connection.token}`,...body===undefined?{}:{'Content-Type':'application/json'}},body});}
    catch {signal?.throwIfAborted();throw Error('A central está indisponível. Confira a conexão; o pedido não será repetido automaticamente.');}
    if(!response.ok){await response.body?.cancel();throw centralError(response.status);}
    const bytes=await readLimited(response,binary?115200:JSON_LIMIT);
    if(binary){if(bytes.length!==0&&bytes.length!==115200)throw Error('Imagem da central fora do formato.');return bytes;}
    if(!(response.headers.get('content-type')||'').includes('application/json'))throw Error('Resposta da central inválida.');
    let value;try{value=JSON.parse(bytes.toString());}catch{throw Error('Resposta da central inválida.');}
    if(!value||value.ok!==true)throw Error('A central não confirmou o pedido.');
    return value;
  }
  socket() {
    const url=new URL('/v2/raspberry/socket',this.connection.baseUrl);url.protocol=url.protocol==='https:'?'wss:':'ws:';
    return new this.Socket(url,{headers:{Authorization:`Bearer ${this.connection.token}`},handshakeTimeout:10000,
      maxPayload:JSON_LIMIT,perMessageDeflate:false,followRedirects:false});
  }
}

function publicState(value) {
  const p=value?.boundProfile,s=value?.state;
  if(value?.version!=='raspberry-v1'||!p||typeof p.id!=='string'||!safeText(p.name,100)||!s||!Array.isArray(s.profiles)||s.profiles.some(x=>x.id!==p.id)||
    (value.activeId!==null&&value.activeId!==p.id)||!s.settings||!Array.isArray(s.jobs)||!Array.isArray(s.routines))throw Error('Estado do perfil na central inválido.');
  // Project the central response, never forwarding its arbitrary top-level
  // properties (credentials, admin metadata or another client's status).
  return {state:{schema:1,profiles:s.profiles,jobs:s.jobs,routines:s.routines,settings:s.settings,pet:s.pet||{},deliveries:[],media:[]},
    activeId:value.activeId,screen:value.screen||{mode:'face',revision:0},screenAck:null,
    connections:value.connections||{},configuration:{},device:null,metrics:{},sources:[],
    central:{connected:true,version:'raspberry-v1',profileName:p.name},busy:value.busy===true,labActive:value.labActive===true};
}

export function createCentralApp(central,{prepareMusic=prepareMusicPlayer}={}) {
  let owner=null,working=false,lastState=null;const sessions=new Set();
  const failMutation=()=>{throw Error('Essa configuração é gerenciada pela central da AIA.');};
  const app={central,remote:true,metrics:{},prepareMusic,
    companion:{store:{snapshot:()=>lastState?.state||{profiles:[],jobs:[],routines:[],settings:{},pet:{}},update:failMutation}},
    display:{screen:{mode:'face',revision:0},ack:null,frame:null},
    integrations:{status:()=>lastState?.connections||{},publicSettings:()=>({}),lastSources:[],configure:failMutation,
      async music(action,_query,signal){if(action!=='pause')throw Error('Use o menu Música para esse pedido.');return central.request('music',{action:'pause'},{signal});},
      bodyStatus:async()=>({configured:false,available:false,ready:false,separate_controller_required:true})},
    device:()=>null,deviceConversationActive:()=>false,busy:()=>working||!!owner,labActive:()=>!!owner,
    acquireLab(next){if(working||owner)throw Error('AIA está em uso.');owner=next;},
    releaseLab(next){if(owner===next)owner=null;},
    registerSession(session){sessions.add(session);},unregisterSession(session){sessions.delete(session);},
    async panelState(signal){const value=publicState(await central.request('state',undefined,{signal}));lastState=value;app.display.screen=value.screen;return value;},
    frame:signal=>central.request('frame',undefined,{signal,binary:true}),
    async text(text,signal){
      if(app.busy())throw Error('Pause a conversa antes de enviar este pedido.');
      if(!safeText(text,2000)||!text.trim())throw Error('Use uma mensagem de 1 a 2.000 caracteres.');
      working=true;try{const result=await central.request('text',{text:text.trim()},{signal});if(!safeText(result.text,2500)||!result.text.trim())throw Error('Resposta da central inválida.');return result.text;}finally{working=false;}
    },
    async profile(input,signal){if(app.busy())throw Error('Pause a conversa antes de trocar o perfil.');if(!['select','leave'].includes(input?.action))return failMutation();working=true;try{return await central.request('profile',{action:input.action,...typeof input.id==='string'?{id:input.id}:{}},{signal});}finally{working=false;}},
    cancelTransport(){for(const s of [...sessions])s.close('Serviço encerrado.');},
  };
  return app;
}

export function buildCentralServer(config,connection,options={}) {
  const central=new CentralClient(connection,options),app=createCentralApp(central,options);
  const server=createServer((req,res)=>{
    const ok=req.method==='GET'&&req.url==='/health';
    const body=JSON.stringify(ok?{ok:true,provider:'central',busy:app.busy()}:{error:'Use a interface local da AIA.'});
    res.writeHead(ok?200:404,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store'}).end(body);
  });
  server.aia=app;server.on('close',()=>app.cancelTransport());return server;
}

export class CentralLabRelay {
  constructor(client,_config,app,{clock=Date.now}={}) {
    this.client=client;this.app=app;this.clock=clock;this.owner=Symbol('central-lab');this.closed=false;this.ready=false;this.turn=0;this.started=clock();this.lastPong=clock();
    this.musicPending=null;this.musicSeen=new Set();
    app.acquireLab(this.owner);
    try {this.upstream=app.central.socket();}catch(error){app.releaseLab(this.owner);throw error;}
    app.registerSession(this);
    this.deadline=setTimeout(()=>this.fail('A central demorou a abrir a conversa. Retome para tentar novamente.'),20000);
    this.timer=setInterval(()=>this.tick(),10000);this.timer.unref?.();
    client.on('message',(data,binary)=>this.fromClient(data,binary));
    client.on('close',()=>this.close('Microfone desligado.'));
    client.on('error',()=>this.close('Conexão local encerrada.'));
    this.upstream.on('message',(data,binary)=>this.fromCentral(data,binary));
    this.upstream.on('pong',()=>{this.lastPong=this.clock();});
    this.upstream.on('error',()=>this.fail('Não consegui conectar à central. Confira a internet e retome.'));
    this.upstream.on('close',()=>this.close('A conexão com a central encerrou. Clique em Retomar para continuar.'));
    this.send({type:'state',state:'connecting'});
  }
  send(value){if(this.closed||this.client.readyState!==1)return false;if(this.client.bufferedAmount>JSON_LIMIT){this.close('A reprodução atrasou. Retome para continuar.');return false;}this.client.send(JSON.stringify(value));return true;}
  tick(){if(this.closed)return;if(this.clock()-this.started>31*60000)return this.close('Conversa pausada. Clique em Retomar para continuar.');if(this.upstream.readyState===1){if(this.clock()-this.lastPong>35000)return this.fail('A conexão com a central parou. Retome para tentar novamente.');this.upstream.ping();}}
  fromClient(data,binary){
    if(this.closed)return;
    if(binary){if(!this.ready)return;if(!data.length||data.length%2||data.length>19200)return this.fail('Formato de áudio inválido.');}
    else {
      let e;try{e=JSON.parse(data.toString());}catch{return this.fail('Mensagem local inválida.');}
      if(!e||typeof e!=='object'||Array.isArray(e))return this.fail('Mensagem local inválida.');
      if(e.type==='stop')return this.close('Microfone desligado. Retome quando quiser.');
      if(!this.ready)return;
      if(e.type==='interrupt'){this.cancelMusic();data=JSON.stringify({type:'interrupt'});}
      else if(e.type==='played'&&turnNumber(e.turn))data=JSON.stringify({type:'played',turn:e.turn});
      else if(e.type==='text'&&safeText(e.text,2000)&&e.text.trim()){this.cancelMusic();data=JSON.stringify({type:'text',text:e.text.trim()});}
      else return this.fail('Mensagem local inválida.');
    }
    if(this.upstream.readyState!==1)return this.close('A central desconectou. Retome a conversa.');
    if(this.upstream.bufferedAmount>192000)return this.fail('A internet não está acompanhando o áudio. Retome para tentar novamente.');
    this.upstream.send(data,{binary});
  }
  fromCentral(data,binary){
    if(this.closed)return;if(binary||data.length>JSON_LIMIT)return this.fail('Resposta de voz inválida.');
    let e,out;try{e=JSON.parse(data.toString());}catch{return this.fail('Resposta de voz inválida.');}
    if(!e||typeof e!=='object'||Array.isArray(e))return this.fail('Resposta de voz inválida.');
    if(e.type==='music_prepare')return this.prepareMusic(e);
    if(e.type==='music_prepare_cancel'){
      if(!uuid(e.id))return this.fail('A preparação da música recebida da central é inválida.');
      if(this.musicPending?.id===e.id)this.cancelMusic();
      return;
    }
    if(e.type==='ready'&&e.rate===24000){out={type:'ready',rate:24000,idleSeconds:Number(e.idleSeconds)||120};this.ready=true;clearTimeout(this.deadline);}
    else if(e.type==='state'&&STATES.has(e.state)&&(!e.detail||safeText(e.detail,1000)))out={type:'state',state:e.state,...e.detail?{detail:e.detail}:{}};
    else if(e.type==='clear'&&turnNumber(e.turn)){this.cancelMusic();this.turn=e.turn;out={type:'clear',turn:e.turn};}
    else if(e.type==='transcript'&&['user','assistant'].includes(e.role)&&turnNumber(e.turn)&&safeText(e.text,2500))out={type:'transcript',role:e.role,text:e.text,turn:e.turn};
    else if(e.type==='audio'&&turnNumber(e.turn)&&safeText(e.audio,JSON_LIMIT)&&/^[A-Za-z0-9+/]+={0,2}$/.test(e.audio)&&e.audio.length%4===0&&Buffer.from(e.audio,'base64').length%2===0)out={type:'audio',audio:e.audio,turn:e.turn};
    else if(e.type==='audio_end'&&turnNumber(e.turn))out={type:'audio_end',turn:e.turn};
    else if(e.type==='error'&&safeText(e.message,1000)){this.send({type:'error',message:e.message});return this.close('A central encerrou a conversa.');}
    else if(e.type==='stopped'&&safeText(e.reason,1000))return this.close(e.reason);
    else return this.fail('A central enviou um evento de voz inválido.');
    this.send(out);
  }
  prepareMusic(event){
    if(!this.ready||!uuid(event.id)||!Number.isInteger(event.timeoutMs)||event.timeoutMs<1000||event.timeoutMs>30000)
      return this.fail('A preparação da música recebida da central é inválida.');
    if(this.musicSeen.has(event.id))return;
    if(this.musicPending||this.musicSeen.size>=64)return this.fail('A preparação da música já está em andamento.');
    this.musicSeen.add(event.id);
    const pending={id:event.id,controller:new AbortController(),deadline:this.clock()+event.timeoutMs};
    this.musicPending=pending;
    pending.timer=setTimeout(()=>{if(this.musicPending===pending)this.cancelMusic();},event.timeoutMs);
    pending.timer.unref?.();
    // Preparation is a private control exchange. No event, helper output or
    // credential is passed to the renderer or audio player in the browser.
    Promise.resolve().then(()=>{
      if(pending.controller.signal.aborted)return {ok:false};
      return this.app.prepareMusic(pending.controller.signal,{timeoutMs:event.timeoutMs});
    }).catch(()=>({ok:false})).then(result=>{
      if(this.closed||this.musicPending!==pending||pending.controller.signal.aborted)return;
      if(this.clock()>=pending.deadline){this.cancelMusic();return;}
      clearTimeout(pending.timer);this.musicPending=null;
      if(this.upstream.readyState!==1)return;
      if(this.upstream.bufferedAmount>192000)return this.fail('A conexão atrasou. Retome para tentar novamente.');
      const response={type:'music_prepared',id:pending.id,ok:result?.ok===true&&uuid(result.playerId)};
      if(response.ok)response.playerId=result.playerId;
      this.upstream.send(JSON.stringify(response));
    });
  }
  cancelMusic(){const pending=this.musicPending;if(!pending)return;this.musicPending=null;clearTimeout(pending.timer);pending.controller.abort();}
  fail(reason){if(this.closed)return;this.send({type:'error',message:reason});this.close(reason);}
  close(reason='Conversa encerrada.'){
    if(this.closed)return;
    // Mark first to prevent recursive close when the browser is backpressured.
    this.closed=true;clearTimeout(this.deadline);clearInterval(this.timer);this.cancelMusic();this.ready=false;
    if(this.client.readyState===1){if(this.client.bufferedAmount<=JSON_LIMIT){this.client.send(JSON.stringify({type:'clear',turn:++this.turn}));this.client.send(JSON.stringify({type:'stopped',reason}));}this.client.close(1000,'Sessão encerrada');}
    if(this.upstream.readyState===1){this.upstream.send(JSON.stringify({type:'stop'}));this.upstream.close(1000,'Sessão encerrada');setTimeout(()=>{if(this.upstream.readyState!==3)this.upstream.terminate();},1000).unref?.();}
    else if(this.upstream.readyState!==3)this.upstream.terminate();
    this.app.unregisterSession(this);this.app.releaseLab(this.owner);
  }
}
