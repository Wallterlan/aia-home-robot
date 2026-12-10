import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const operations=new Set(['status','start-scan','stop-scan','pair','connect','disconnect','forget','pair-response','cancel-pair','audio-output']);
const canFinish=new Set(['status','stop-scan','cancel-pair','pair-response']);
const unavailable=message=>({available:false,powered:false,scanning:false,simulation:false,devices:[],outputs:[],pendingPair:null,job:null,notice:message});
export function checkedArguments(op,input={}){
 if(!operations.has(op))throw Error('Ação Bluetooth desconhecida.');
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Pedido inválido.');
 const string=(key,max=200)=>{if(typeof input[key]!=='string'||!input[key]||input[key].length>max||/[\x00-\x1f]/.test(input[key]))throw Error('Identificação inválida.');return input[key];};
 if(['pair','connect','disconnect','forget'].includes(op)){
  const result={deviceId:string('deviceId')};
  if(op==='forget'){if(input.confirmed!==true)throw Error('Confirme que deseja esquecer este dispositivo.');result.confirmed=true;}
  return result;
 }
 if(op==='audio-output')return {outputId:string('outputId',160)};
 if(op==='pair-response'){
  if(typeof input.accepted!=='boolean')throw Error('Confirmação inválida.');
  const result={challengeId:string('challengeId'),accepted:input.accepted};
  if(input.value!==undefined){result.value=string('value',16);}
  return result;
 }
 return {};
}

export class PythonBridge{
 constructor({python=process.env.AIA_BLUETOOTH_PYTHON||'python3',spawnProcess=spawn,timeout=12000}={}){
  this.python=python;this.spawnProcess=spawnProcess;this.timeout=timeout;this.child=null;this.waiting=new Map();this.counter=0;this.closed=false;
 }
 start(){
  if(this.child)return;
  if(this.closed)throw Error('Gerenciador de Bluetooth encerrado.');
  const child=this.spawnProcess(this.python,[fileURLToPath(new URL('../pi/bridge.py',import.meta.url)),'--real'],{stdio:['pipe','pipe','pipe'],shell:false});
  this.child=child;let buffer='';
  const fail=()=>{if(this.child===child)this.child=null;for(const [id,p] of this.waiting){if(p.child!==child)continue;clearTimeout(p.timer);p.reject(Error('O serviço Bluetooth não respondeu. Confira as dependências no Raspberry.'));this.waiting.delete(id);}};
  child.on('error',fail);child.on('exit',fail);child.stdin.on('error',fail);child.stderr.on('data',()=>{});
  child.stdout.on('data',chunk=>{
   buffer+=chunk.toString();if(Buffer.byteLength(buffer)>262144){child.kill();fail();return;}
   while(buffer.includes('\n')){
    const end=buffer.indexOf('\n'),line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line.trim())continue;
    let reply;try{reply=JSON.parse(line);}catch{child.kill();fail();return;}
    const p=this.waiting.get(reply.id);if(!p)continue;clearTimeout(p.timer);this.waiting.delete(reply.id);
    if(reply.error)p.reject(Error(reply.error.message||'Não foi possível concluir a operação Bluetooth.'));else p.resolve(reply.result);
   }
  });
 }
 request(op,args={}){
  if(this.waiting.size>=16)return Promise.reject(Error('Aguarde a consulta Bluetooth anterior.'));
  this.start();const child=this.child,id=++this.counter;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.waiting.delete(id);reject(Error('Bluetooth demorou para responder. Confira o estado antes de tentar novamente.'));},this.timeout);
   this.waiting.set(id,{resolve,reject,timer,child});
   child.stdin.write(JSON.stringify({id,op,args})+'\n',error=>{if(error){clearTimeout(timer);this.waiting.delete(id);reject(Error('Conexão local Bluetooth interrompida.'));}});
  });
 }
 close(){this.closed=true;this.child?.kill('SIGTERM');this.child=null;for(const p of this.waiting.values()){clearTimeout(p.timer);p.reject(Error('Bluetooth encerrado.'));}this.waiting.clear();}
}

export function createBluetoothAPI({mode=process.env.AIA_BLUETOOTH_MODE||'off',platform=process.platform,worker=null,workerFactory=()=>new PythonBridge(),busy=()=>false}={}){
 let active=worker,stopped=false;
 async function status(){
  if(mode!=='native')return unavailable('Bluetooth ainda não foi ativado nesta instalação.');
  if(platform!=='linux')return unavailable('O Bluetooth real desta interface funciona somente no Raspberry/Linux.');
  if(stopped)return unavailable('Gerenciador encerrado.');
  try{active||=workerFactory();return {...await active.request('status'),simulation:false};}
  catch(error){return unavailable(error.message);}
 }
 async function execute(op,args){
  args=checkedArguments(op,args);
  if(mode!=='native'||platform!=='linux'||stopped)throw Error('A conexão real será ativada no Raspberry após a instalação.');
  if(!canFinish.has(op)&&busy())throw Error('Pause a conversa antes de procurar ou alterar dispositivos.');
  active||=workerFactory();return active.request(op,args);
 }
 async function handle(route,req,res,body,send){
  const op=route.slice('/api/bluetooth/'.length);
  if(op==='status'&&req.method==='GET')return send(res,200,await status());
  if(req.method!=='POST')return send(res,405,{error:'Método inválido.'});
  if(!operations.has(op)||op==='status')return send(res,404,{error:'Ação indisponível.'});
  if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,400,{error:'Use JSON.'});
  try{
   const input=JSON.parse((await body(req,4096)).toString());return send(res,200,await execute(op,input));
  }catch(error){return send(res,400,{error:error.message||'Não foi possível concluir.'});}
 }
 return {status,execute,handle,stop(){stopped=true;active?.close();active=null;}};
}
