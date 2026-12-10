import {timingSafeEqual} from 'node:crypto';
import {EmailService} from './email.mjs';
import {CalendarConnect} from './calendar-connect.mjs';
import {readingCatalog,addReading,removeReading,bindRoutineReading,createReadingRoutine} from './readings.mjs';
const same=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const send=(res,status,value)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(value));
const routes=new Set(['email/configure','email/begin','email/finish','email/cancel','email/disconnect','printer/configure','printer/watch','calendar/configure','calendar/begin','calendar/finish','calendar/cancel','calendar/disconnect','reading/add','reading/remove','reading/bind','reading/routine']);
export function buildAdmin(config,store,{busy=()=>false,metrics=()=>[],fetcher=fetch,clock=Date.now,integrations=null,musicStatus=()=>({configured:false}),printerStatus=()=>({configured:false})}={}){
 const calendar=new CalendarConnect(config.dataDir,store,{fetcher,clock});const email=new EmailService(config.dataDir,store,{fetcher,clock});
 const status=()=>{const s=store.snapshot();return {ok:true,version:config.releaseVersion||'offline-v05',simulation:config.simulation===true,storageHealthy:!store.fault,timezone:config.timezone,voice:config.voice||'marin',busy:busy(),profiles:s.profiles.map(({id,name,role})=>({id,name,role})),calendar:calendar.status(),email:email.status(),music:musicStatus(),printer:{...(integrations?.publicSettings().printer||{}),cloud:printerStatus()},readings:readingCatalog(store),routines:s.routines.filter(r=>r.kind==='reading'),quiet:{start:s.settings.quietStart,end:s.settings.quietEnd},metrics:metrics()};};
 return {calendar,email,status,async handle(req,res){
  if(!config.adminToken||!same(req.headers.authorization,'Bearer '+config.adminToken)){send(res,401,{error:'Acesso de manutenção necessário.'});return;}
  const path=req.url.slice('/v2/admin/'.length);
  if(req.method==='GET'&&path==='status'){send(res,200,status());return;}
  if(req.method!=='POST'||req.headers['content-type']!=='application/json'||!routes.has(path)){send(res,404,{error:'Ação de manutenção desconhecida.'});return;}
  if(config.simulation&&(path.startsWith('calendar/')||path.startsWith('email/')||path.startsWith('printer/'))){send(res,403,{error:'Contas reais ficam desligadas neste laboratório de simulação.'});return;}
  try{
   const parts=[];let size=0;for await(const p of req){size+=p.length;if(size>16000){send(res,413,{error:'Entrada muito grande.'});return;}parts.push(p);}const input=JSON.parse(Buffer.concat(parts));
   if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Dados inválidos.');
   if(store.fault&&!['calendar/disconnect','calendar/cancel','email/disconnect','email/cancel'].includes(path)){send(res,503,{error:'A memória precisa de recuperação antes de novas alterações.'});return;}
   if(busy()&&!['calendar/finish','calendar/cancel','calendar/disconnect','email/finish','email/cancel','email/disconnect'].includes(path)){send(res,409,{error:'Encerre a conversa antes de alterar a configuração.'});return;}
   let result;
   switch(path){
    case 'email/configure':result=email.configure(input);break;
    case 'email/begin':result=email.begin(input);break;
    case 'email/finish':result=await email.finish(input);break;
    case 'email/cancel':result=email.cancel(input);break;
    case 'email/disconnect':result=await email.disconnect(input);break;
    case 'printer/configure':if(!integrations)throw Error('Conector não disponível.');result=integrations.configure('printer',{enabled:input.enabled===true,source:'relay'});break;
    case 'printer/watch':{
     if(!integrations)throw Error('Conector não disponível.');
     if(typeof input.enabled!=='boolean'||typeof input.profileId!=='string'||Object.keys(input).some(k=>!['enabled','profileId'].includes(k)))throw Error('Informe enabled como booleano e um profileId existente.');
     const profile=store.snapshot().profiles.find(p=>p.id===input.profileId);
     if(!profile||profile.role!=='adult')throw Error('Escolha um perfil adulto existente para os avisos.');
     const printer=integrations.reload().printer;
     if(!printer?.enabled)throw Error('Configure a conexão da impressora antes dos avisos.');
     if(!input.enabled&&printer.watch?.enabled&&printer.watch.profileId!==profile.id)throw Error('Os avisos pertencem a outro perfil.');
     const unchanged=input.enabled?printer.watch?.enabled===true&&printer.watch.profileId===profile.id:printer.watch?.enabled!==true;
     // A repeated maintenance request must not discard the current job
     // baseline or cancel a notice that arrived after the first request.
     result=unchanged?{ok:true,text:input.enabled?'Avisos da impressora já estão ativados para este perfil.':'Avisos da impressora já estão desligados.'}:await integrations.perform({service:'printer',action:input.enabled?'watch':'unwatch',profileId:profile.id});
     result={...result,enabled:input.enabled,profileId:profile.id,unchanged};
     break;
    }
    case 'calendar/configure':result=calendar.configure(input);break;
    case 'calendar/begin':result=calendar.begin(input);break;
    case 'calendar/finish':result=await calendar.finish(input);break;
    case 'calendar/cancel':result=calendar.cancel(input.browserNonce);break;
    case 'calendar/disconnect':result=await calendar.disconnect();break;
    case 'reading/add':result=addReading(store,input);break;
    case 'reading/remove':result=removeReading(store,input.id);break;
    case 'reading/bind':result=bindRoutineReading(store,input);break;
    case 'reading/routine':result=createReadingRoutine(store,input,clock);break;
   }
   send(res,200,{ok:true,...result});
  }catch(e){send(res,400,{error:e instanceof SyntaxError?'Dados inválidos.':e.code?'Não foi possível acessar a configuração; os arquivos foram preservados.':String(e.message||'Não foi possível concluir.').slice(0,260)});}
 }};
}
