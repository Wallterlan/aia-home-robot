// Candidate handlers and scheduler execute directly, with no listening socket.
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {join,relative} from 'node:path';import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import net from 'node:net';import tls from 'node:tls';
const app=new URL('../',import.meta.url);
let networkCalls=0;const forbidden=()=>{networkCalls++;throw Error('No network permitted');};
net.Server.prototype.listen=forbidden;net.Socket.prototype.connect=forbidden;tls.connect=forbidden;globalThis.fetch=forbidden;syncBuiltinESMExports();
const {buildServer}=await import(new URL('src/server.mjs',app));
const {testTone,MAX_OUTPUT_BYTES}=await import(new URL('src/audio.mjs',app));
const {prepareSpeakerPCM}=await import(new URL('src/playback.mjs',app));
const {quietNow}=await import(new URL('src/scheduler.mjs',app));
const {NOTICE_CACHE_BYTES,NOTICE_CACHE_PROFILES,NOTICE_PREPARE_MS}=await import(new URL('src/prepared-head-notices.mjs',app));
const hash=b=>createHash('sha256').update(b).digest('hex');
function tree(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?tree(join(dir,e.name)):[join(dir,e.name)]);}
const root=fileURLToPath(app),before=Object.fromEntries(tree(root).map(p=>[relative(root,p),hash(readFileSync(p))]));
class Response extends EventEmitter {
 statusCode=0;headers={};parts=[];headersSent=false;writableEnded=false;destroyed=false;rejectAudio=false;
 writeHead(status,headers){if(this.rejectAudio&&status===200&&headers['Content-Type']==='audio/pcm')throw Error('Synthetic connection lost before audio');this.statusCode=status;this.headers=Object.fromEntries(Object.entries(headers).map(([k,v])=>[k.toLowerCase(),String(v)]));this.headersSent=true;return this;}
 write(data){this.parts.push(Buffer.from(data));return true;}
 end(data){if(data!==undefined)this.write(data);this.writableEnded=true;this.emit('finish');return this;}
 get body(){return Buffer.concat(this.parts);}
}
async function until(fn){const end=performance.now()+2000;while(!fn()){assert.ok(performance.now()<end,'Fixture phase timeout');await new Promise(r=>setImmediate(r));}}
const token='fictitious-notice-token';const cases=[];
async function scenario(name,run,configPatch={}){
 const dir=mkdtempSync(join(tmpdir(),'aia-prepared-notices-')),generations=[],requests=[];let concurrent=0,peak=0,jobCounter=0,voiceCalls=0;
 const server=buildServer({dataDir:dir,timezone:'America/Fortaleza',provider:'openai',openaiKey:'synthetic-unused',token,voice:'marin',...configPatch},
 {maintenance:false,transcribe:async()=>{voiceCalls++;return 'Quanto é dois mais dois?';},provider:async()=> 'Quatro.',speak:async(text,config,signal)=>{
   assert.equal(config.voice,'marin');if(text==='Quatro.')return testTone();
   concurrent++;peak=Math.max(peak,concurrent);let resolve,reject;
   const promise=new Promise((a,b)=>{resolve=a;reject=b;});const g={text,signal,settled:false,resolve(pcm=testTone()){if(this.settled)return;this.settled=true;resolve(pcm);},reject(){if(this.settled)return;this.settled=true;reject(Error('Synthetic TTS failure'));}};
   generations.push(g);try{return await promise;}finally{concurrent--;}
 }});
 const c=server.aia.companion,store=c.store;
 store.update(s=>{s.settings.quietStart=s.settings.quietEnd='00:00';for(let i=0;i<NOTICE_CACHE_PROFILES;i++)s.profiles.push({id:`person-${i}`,name:`Pessoa ${i}`,role:'adult',memories:[],items:[]});});
 c.setActive('person-0');
 function seed(profileId='person-0',kind='timer') {const id=`job-${jobCounter++}`;store.update(s=>s.jobs.push({id,profileId,label:`Aviso ${id}`,kind,dueAt:new Date(Date.now()-10).toISOString(),state:'pending',createdAt:new Date().toISOString(),...(kind==='printer'?{printer:{state:'FINISH',name:'Impressora fictícia',occurredAt:new Date().toISOString()}}:{})}));return id;}
 function open(path,{method='GET',headers={},body=Buffer.alloc(0),rejectAudio=false}={}) {
  const req=new PassThrough();Object.assign(req,{url:path,method,httpVersion:'1.1',headers:{authorization:`Bearer ${token}`,...headers},complete:false});req.once('end',()=>{req.complete=true;});
  const res=new Response();res.rejectAudio=rejectAudio;const done=Promise.resolve(server.listeners('request')[0](req,res));done.catch(()=>{});queueMicrotask(()=>req.end(body));
  const call={req,res,done};requests.push(call);return call;
 }
 async function get(options){const r=open('/v1/device/event',options);await r.done;return r.res;}
 async function settle(index=generations.length-1,pcm){generations[index].resolve(pcm);await until(()=>!server.aia.noticePreparation().preparing);}
 async function ack(delivery,played=true){const r=open('/v1/device/ack',{method:'POST',headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({deliveryId:delivery,played}))});await r.done;return r.res;}
 async function capabilities(){const r=open('/v1/device/capabilities');await r.done;assert.equal(r.res.statusCode,200);assert.ok(r.res.body.length<1024);const value=JSON.parse(r.res.body);assert.equal(typeof value.noticePreparing,'boolean');assert.ok(Number.isInteger(value.noticeReady)&&value.noticeReady>=0);assert.ok(Number.isInteger(value.noticeOutstanding)&&value.noticeOutstanding>=0);return value;}
 function state(){const r=server.aia.noticePreparation();assert.ok(r.cachedBytes+r.reservedBytes<=NOTICE_CACHE_BYTES);assert.ok(r.cachedProfiles<=NOTICE_CACHE_PROFILES);return r;}
 try{await run({server,c,store,seed,open,get,settle,ack,capabilities,generations,state,get peak(){return peak;},get voiceCalls(){return voiceCalls;}});assert.ok(peak<=1,'Only one background TTS generation globally');cases.push({name,passed:true,peakNoticeGenerations:peak});}
 finally{server.emit('close');for(const g of generations)g.resolve();await Promise.allSettled(requests.map(r=>r.done));await until(()=>!server.aia.noticePreparation().preparing);for(const r of requests)r.req.destroy();rmSync(dir,{recursive:true,force:true});}
}
await scenario('empty queue204 without a generation',async f=>{assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,0);});
await scenario('operational notice counters are authenticated and absent from public health',async f=>{
 f.seed();await f.get();const denied=f.open('/v1/device/capabilities',{headers:{authorization:'Bearer wrong'}});await denied.done;assert.equal(denied.res.statusCode,401);
 const health=f.open('/health',{headers:{authorization:''}});await health.done;assert.equal(health.res.statusCode,200);const publicValue=JSON.parse(health.res.body);for(const k of ['noticePreparing','noticeReady','noticeOutstanding'])assert.equal(publicValue[k],undefined);
 const value=await f.capabilities();assert.equal(value.noticePreparing,true);assert.equal(value.noticeReady,0);assert.equal(value.noticeOutstanding,1);assert.doesNotMatch(JSON.stringify(value),/person-|job-|Pessoa|Aviso/);await f.settle();
});
await scenario('production minimal health remains only ok while a notice prepares',async f=>{
 f.seed();await f.get();const r=f.open('/health',{headers:{authorization:''}});await r.done;assert.equal(r.res.statusCode,200);assert.deepEqual(JSON.parse(r.res.body),{ok:true});assert.equal((await f.capabilities()).noticePreparing,true);await f.settle();
},{publicHealthMinimal:true});
await scenario('counters distinguish preparing, ready, handed-off, acknowledged and closed',async f=>{
 const pick=v=>[v.noticePreparing,v.noticeReady,v.noticeOutstanding];assert.deepEqual(pick(await f.capabilities()),[false,0,0]);
 f.seed();await f.get();assert.deepEqual(pick(await f.capabilities()),[true,0,1]);await f.settle();assert.deepEqual(pick(await f.capabilities()),[false,1,1]);
 const response=await f.get();assert.deepEqual(pick(await f.capabilities()),[false,0,1]);assert.equal(f.server.aia.busy(),false);
 await f.ack(response.headers['x-aia-delivery']);assert.deepEqual(pick(await f.capabilities()),[false,0,0]);
 f.seed();await f.get();f.server.emit('close');assert.deepEqual(pick(await f.capabilities()),[true,0,0]);await f.settle();assert.deepEqual(pick(await f.capabilities()),[false,0,0]);
});
await scenario('expiration clears ready and outstanding counters; shared Pi claim is visible without IDs',async f=>{
 const pick=v=>[v.noticePreparing,v.noticeReady,v.noticeOutstanding];f.seed();await f.get();await f.settle();f.store.update(s=>s.deliveries[0].expiresAt=new Date(Date.now()-1).toISOString());await f.get();assert.deepEqual(pick(await f.capabilities()),[false,0,0]);
 f.seed('person-1');f.c.scheduler.tick();assert.ok(f.c.scheduler.claim('person-1'));assert.deepEqual(pick(await f.capabilities()),[false,0,1]);
});
await scenario('unauthorized and cross-origin calls cannot claim or generate',async f=>{
 f.seed();assert.equal((await f.get({headers:{authorization:'Bearer wrong'}})).statusCode,401);assert.equal((await f.get({headers:{origin:'https://example.invalid'}})).statusCode,403);
 assert.equal(f.generations.length,0);assert.equal(f.store.snapshot().deliveries.length,0);
});
await scenario('first and repeated polls204 while TTS held; one PCM delivery and truthful ACK',async f=>{
 f.seed();assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);assert.equal(f.server.aia.busy(),false);assert.equal(f.c.notice,null);f.state();
 for(let i=0;i<10;i++)assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);
 await f.settle();const r=await f.get();assert.equal(r.statusCode,200);assert.deepEqual(r.body,prepareSpeakerPCM(testTone()));assert.equal(r.headers['x-c3-playback'],'speaker-v1');assert.equal(r.headers['x-aia-continue'],'1');
 assert.equal(f.store.snapshot().deliveries[0].state,'claimed');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);
 assert.equal((await f.ack(r.headers['x-aia-delivery'])).statusCode,200);assert.equal(f.store.snapshot().deliveries[0].state,'played');assert.equal(f.state().cachedBytes,0);
});
await scenario('real voice handler remains admissible during held notice preparation',async f=>{
 f.seed();await f.get();const voice=f.open('/v1/voice',{method:'POST',headers:{'content-type':'audio/pcm'},body:testTone()});await voice.done;
 assert.equal(voice.res.statusCode,200);assert.equal(f.voiceCalls,1);assert.equal(f.generations.length,1);assert.equal(f.generations[0].signal.aborted,false);await f.settle();assert.equal((await f.get()).statusCode,200);
});
await scenario('profile switch does not leak, regenerate or run two notice providers',async f=>{
 f.seed();f.seed('person-1');await f.get();assert.match(f.generations[0].text,/Pessoa 0/);
 f.c.setActive('person-1');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);await f.settle(0);
 assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,2);assert.match(f.generations[1].text,/Pessoa 1/);await f.settle(1);
 const second=await f.get();assert.equal(second.statusCode,200);const d=f.store.snapshot().deliveries.find(x=>x.id===second.headers['x-aia-delivery']);assert.equal(d.profileId,'person-1');
 f.c.setActive('person-0');const first=await f.get();assert.equal(first.statusCode,200);assert.notEqual(first.headers['x-aia-delivery'],second.headers['x-aia-delivery']);assert.equal(f.generations.length,2);
});
await scenario('profile pending confirmation blocks a ready notice without consuming it',async f=>{
 f.seed();await f.get();await f.settle();f.c.pending={kind:'profile',expiresAt:Date.now()+10000};assert.equal((await f.get()).statusCode,204);assert.ok(f.state().cachedBytes>0);f.c.pending=null;assert.equal((await f.get()).statusCode,200);
});
await scenario('active head session and lab ownership defer ready delivery',async f=>{
 f.seed();await f.get();const owner=Symbol('synthetic-lab');f.server.aia.acquireLab(owner);await f.settle();assert.equal((await f.get()).statusCode,204);assert.equal(f.server.aia.labNotice(owner),null);await f.server.aia.releaseLab(owner);
 for(const active of [true,false]){const r=f.open('/v1/device/status',{method:'POST',headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({firmware:'C3-VOZ-WIFI-09',state:active?'listening':'ready',conversation_active:active}))});await r.done;assert.equal(r.res.statusCode,200);if(active)assert.equal((await f.get()).statusCode,204);}
 assert.equal((await f.get()).statusCode,200);assert.equal(f.generations.length,1);
});
await scenario('expiration cancels preparation without replay or overwriting scheduler history',async f=>{
 f.seed();await f.get();f.store.update(s=>s.deliveries[0].expiresAt=new Date(Date.now()-1).toISOString());assert.equal((await f.get()).statusCode,204);assert.equal(f.generations[0].signal.aborted,true);assert.equal(f.store.snapshot().jobs[0].state,'no_response');await f.settle();assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);assert.equal(f.state().cachedBytes,0);
});
await scenario('user cancellation before preparation ends is not overwritten as failed',async f=>{
 const id=f.seed();await f.get();f.c.scheduler.settle('person-0',id,'cancel');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations[0].signal.aborted,true);await f.settle();assert.equal(f.store.snapshot().jobs[0].state,'cancelled');assert.equal(f.store.snapshot().deliveries[0].state,'settled');assert.equal(f.state().cachedBytes,0);
});
await scenario('removed owner never receives cached or late PCM',async f=>{
 f.seed();await f.get();f.store.update(s=>{s.profiles=s.profiles.filter(p=>p.id!=='person-0');});assert.equal((await f.get()).statusCode,204);assert.equal(f.generations[0].signal.aborted,true);await f.settle();assert.equal((await f.get()).statusCode,204);assert.equal(f.state().cachedBytes,0);
});
await scenario('provider failure surfaces once and never auto-retries the claim',async f=>{
 f.seed();await f.get();f.generations[0].reject();await until(()=>!f.state().preparing);assert.equal((await f.get()).statusCode,502);assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);assert.equal(f.store.snapshot().deliveries[0].state,'failed');
});
await scenario('45-second deadline aborts without permitting a parallel uncooperative generation',async f=>{
 const original=globalThis.setTimeout;let fire;
 globalThis.setTimeout=(fn,ms,...args)=>ms===45000?(fire=fn,{unref(){}}):original(fn,ms,...args);
 try{f.seed();f.seed('person-1');await f.get();assert.equal(typeof fire,'function');fire();assert.equal(f.generations[0].signal.aborted,true);f.c.setActive('person-1');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);await f.settle(0);f.c.setActive('person-0');assert.equal((await f.get()).statusCode,502);assert.equal((await f.get()).statusCode,204);}
 finally{globalThis.setTimeout=original;}
});
for(const [name,pcm] of [['empty',Buffer.alloc(0)],['odd',Buffer.alloc(3)],['oversized',Buffer.alloc(MAX_OUTPUT_BYTES+2)]])await scenario('reject '+name+' PCM without delivery or retry',async f=>{
 f.seed();await f.get();await f.settle(0,pcm);assert.equal((await f.get()).statusCode,502);assert.equal((await f.get()).statusCode,204);assert.equal(f.state().cachedBytes,0);assert.equal(f.generations.length,1);
});
await scenario('new quiet interval defers cached notice until permitted',async f=>{
 f.seed();await f.get();await f.settle();
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
 const start=`${parts.hour}:${parts.minute}`,end=`${String((Number(parts.hour)+1)%24).padStart(2,'0')}:${parts.minute}`;
 f.store.update(s=>{s.settings.quietStart=start;s.settings.quietEnd=end;});assert.equal(quietNow(f.store.snapshot().settings,new Date(),'America/Fortaleza'),true);
 assert.equal((await f.get()).statusCode,204);assert.ok(f.state().cachedBytes>0);f.store.update(s=>s.settings.quietEnd=s.settings.quietStart);assert.equal((await f.get()).statusCode,200);assert.equal(f.generations.length,1);
});
await scenario('child quiet policy is respected again at delivery',async f=>{
 f.seed();await f.get();await f.settle();
 const at=Number(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Fortaleza',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
 f.store.update(s=>{const p=s.profiles[0];p.role='child';p.policy={quietStart:`${String(at).padStart(2,'0')}:00`,quietEnd:`${String((at+1)%24).padStart(2,'0')}:00`};});
 assert.equal((await f.get()).statusCode,204);assert.ok(f.state().cachedBytes>0);f.store.update(s=>s.profiles[0].policy.quietEnd=s.profiles[0].policy.quietStart);assert.equal((await f.get()).statusCode,200);
});
await scenario('global PCM cap reserves worst case before claiming another owner',async f=>{
 const pcm=Buffer.alloc(MAX_OUTPUT_BYTES);pcm.writeInt16LE(500,0);
 for(let i=0;i<4;i++){f.seed(`person-${i}`);f.c.setActive(`person-${i}`);assert.equal((await f.get()).statusCode,204);await f.settle(i,pcm);f.state();}
 assert.equal(f.state().cachedBytes,NOTICE_CACHE_BYTES);f.seed('person-4');f.c.setActive('person-4');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,4);assert.equal(f.store.snapshot().deliveries.find(d=>d.profileId==='person-4').state,'pending');
 f.c.setActive('person-0');assert.equal((await f.get()).statusCode,200);f.c.setActive('person-4');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,5);await f.settle(4);f.state();
});
await scenario('different queued notices each generate and deliver once',async f=>{
 f.seed();f.seed();await f.get();await f.settle();const first=await f.get();assert.equal(first.statusCode,200);assert.equal((await f.get()).statusCode,204);await f.settle();const second=await f.get();assert.equal(second.statusCode,200);assert.notEqual(first.headers['x-aia-delivery'],second.headers['x-aia-delivery']);assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,2);
});
await scenario('reading reminder keeps original wording and follow-up only after delivery',async f=>{
 f.seed('person-0','reading');await f.get();assert.match(f.generations[0].text,/chegou o horário de Aviso job-0\. Você já fez sua leitura\?/);assert.equal(f.c.notice,null);await f.settle();const r=await f.get();assert.equal(r.statusCode,200);assert.equal(r.headers['x-aia-continue'],'1');assert.equal(f.c.notice.kind,'reading');
});
await scenario('printer notice keeps wording, no follow-up and marks done only after played ACK',async f=>{
 f.seed('person-0','printer');await f.get();assert.equal(f.generations[0].text,'Pessoa 0, Aviso job-0');await f.settle();const r=await f.get();assert.equal(r.statusCode,200);assert.equal(r.headers['x-aia-continue'],'0');assert.equal(f.c.notice,null);assert.equal(f.store.snapshot().jobs[0].state,'awaiting');await f.ack(r.headers['x-aia-delivery']);assert.equal(f.store.snapshot().jobs[0].state,'done');
});
await scenario('printer-watch cancellation state is preserved and prepared sound discarded',async f=>{
 f.seed('person-0','printer');await f.get();f.store.update(s=>{s.deliveries[0].state='cancelled';s.jobs[0].state='cancelled';});assert.equal((await f.get()).statusCode,204);assert.equal(f.generations[0].signal.aborted,true);await f.settle();assert.equal(f.store.snapshot().jobs[0].state,'cancelled');assert.equal((await f.get()).statusCode,204);
});
await scenario('ready cache expiration discards PCM instead of speaking a stale notice',async f=>{
 f.seed();await f.get();await f.settle();f.store.update(s=>s.deliveries[0].expiresAt=new Date(Date.now()-1).toISOString());assert.equal((await f.get()).statusCode,204);assert.equal(f.state().cachedBytes,0);assert.equal(f.store.snapshot().jobs[0].state,'no_response');assert.equal(f.generations.length,1);
});
await scenario('claim left by a crashed process is not regenerated',async f=>{
 f.seed();f.c.scheduler.tick();const claim=f.c.scheduler.claim('person-0');assert.ok(claim);assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,0);assert.equal(f.store.snapshot().deliveries[0].state,'claimed');
});
await scenario('failed audio response cannot redeliver or regenerate',async f=>{
 f.seed();await f.get();await f.settle();assert.equal((await f.get({rejectAudio:true})).statusCode,502);assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);assert.equal(f.store.snapshot().deliveries[0].state,'failed');
});
await scenario('missing ACK remains claimed without automatic replay',async f=>{
 f.seed();await f.get();await f.settle();assert.equal((await f.get()).statusCode,200);for(let i=0;i<4;i++)assert.equal((await f.get()).statusCode,204);assert.equal(f.store.snapshot().deliveries[0].state,'claimed');assert.equal(f.generations.length,1);
});
await scenario('shutdown aborts and bounds an uncooperative provider without spawning another',async f=>{
 f.seed();f.seed('person-1');await f.get();f.server.emit('close');assert.equal(f.generations[0].signal.aborted,true);assert.equal(f.state().preparing,true);f.c.setActive('person-1');assert.equal((await f.get()).statusCode,204);assert.equal(f.generations.length,1);await f.settle();assert.equal(f.state().cachedBytes,0);assert.equal(f.store.snapshot().jobs[0].state,'failed');
});
assert.equal(NOTICE_PREPARE_MS,45000);assert.equal(networkCalls,0);
for(const [name,h]of Object.entries(before))assert.equal(hash(readFileSync(join(root,name))),h,'Candidate changed while testing');
const report={passed:true,cases,totalCases:cases.length,sources:Object.fromEntries(Object.entries(before).map(([n,h])=>['app/'+n,h])),testSHA256:hash(readFileSync(new URL(import.meta.url))),networkCalls:0,socketsOpened:0,hardwareAccessed:false,realDataRead:false,maximumActiveNoticeGenerations:1,retainedAndReservedPCMCapBytes:NOTICE_CACHE_BYTES,perPCMBytes:MAX_OUTPUT_BYTES,prepareDeadlineMs:NOTICE_PREPARE_MS,sourceUnchanged:true,
 limits:['Fictitious TTS and microphone transcripts; no production provider or physical head acceptance.','Candidate retains at-most-once claims: a crash/lost audio response or missing ACK is not automatically replayed.','Only background notice generation is removed from the HTTP wait. Head TLS/ACK/frame waits and pending wake consumption remain unchanged.','A provider ignoring abort keeps the single generation slot occupied until settling; conversational requests remain admissible.','PCM byte cap excludes existing bounded limiter scratch arrays, object metadata and provider transport buffers.']};
console.log(JSON.stringify({passed:true,cases:cases.length,networkCalls}));
