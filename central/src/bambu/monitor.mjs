import {writeFileSync,chmodSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {BambuStatus} from './bambu-status.mjs';
import {cloudAccessExpiresAt,cloudMqttOptions,verifyCloudAccount,readCloudConfig} from './cloud-account.mjs';
import {RelayClient} from './relay-client.mjs';
function permanentConnectionFailure(error){
 const code=error?.code;
 return typeof code==='number'&&code>0 || typeof code==='string'&&(
  /^(ERR_TLS_|ERR_SSL_|CERT_|CRL_)/.test(code)||
  ['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT',
   'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_VERIFY_LEAF_SIGNATURE','INVALID_CA'].includes(code));
}
// No print, motion, upload or arbitrary command path. The optional fixed pushall
// query only asks for telemetry, as Bambu Studio does when its delta base is absent.
export function observeBambu(connect,c,{clock=Date.now,onState=()=>{},onError=()=>{},setTimer=setTimeout,clearTimer=clearTimeout,requestSnapshot=false,snapshotGraceMs=1500}={}){
 if(typeof requestSnapshot!=='boolean'||!Number.isInteger(snapshotGraceMs)||snapshotGraceMs<0||snapshotGraceMs>30000)throw Error('invalid_snapshot_options');
 // Capture these credentials for this observer. Replacing the account requires
 // a new explicitly started observer, never mutation or automatic renewal.
 c={...c};const options=cloudMqttOptions(c,{clock}),accessExpiresAt=cloudAccessExpiresAt(c);
 const model=new BambuStatus({clock}),topic=`device/${c.serial}/report`,client=connect(options);
 let closed=false,subscribed=false,subscribing=false,pendingReport=null,generation=0,expiryTimer=null,state='connecting',requiresAuthorization=false;
 let snapshotTimer=null,lastSnapshotRequestAt=null,snapshotRequests=0;
 const cancelSnapshot=()=>{if(snapshotTimer!==null){clearTimer(snapshotTimer);snapshotTimer=null;}};
 const accept=payload=>{if(!checkExpiry())return;try{const msg=JSON.parse(payload.toString());if(['client.disconnected','client.connected'].includes(msg?.event?.event)){model.reset();onState({available:false});return;}if(model.accept(msg)){const snap=model.snapshot();onState(snap);if(snap.available)cancelSnapshot();else scheduleSnapshot();}}catch{onError('invalid_report');}};
 const invalidate=()=>{generation++;cancelSnapshot();subscribed=false;subscribing=false;pendingReport=null;model.reset();onState({available:false});};
 const terminate=(next='stopped',code=null,needsAuthorization=false)=>{
  if(closed)return;closed=true;state=next;requiresAuthorization=needsAuthorization;
  if(expiryTimer!==null){clearTimer(expiryTimer);expiryTimer=null;}
  if(client.options)client.options.reconnectPeriod=0;
  invalidate();client.end(true);if(code)onError(code);
 };
 const close=()=>terminate();
 function checkExpiry(){
  if(closed)return false;
  if(accessExpiresAt!==null&&clock()+30000>=accessExpiresAt){terminate('access_expired','cloud_login_expired',true);return false;}
  return true;
 }
 // A failed query consumes its budget too. The budget survives reconnects;
 // no offline queue, retained request, immediate retry, or callback replay.
 function scheduleSnapshot(){
  if(!requestSnapshot||snapshotTimer!==null||!checkExpiry()||!subscribed||!client.connected||model.snapshot().available)return;
  const now=clock(),elapsed=lastSnapshotRequestAt===null?Infinity:Math.max(0,now-lastSnapshotRequestAt);
  const wait=Math.max(snapshotGraceMs,300000-elapsed),current=generation;
  snapshotTimer=setTimer(()=>{
   snapshotTimer=null;
   if(!checkExpiry()||generation!==current||!subscribed||!client.connected||model.snapshot().available)return;
   const at=clock();
   if(lastSnapshotRequestAt!==null&&(at<lastSnapshotRequestAt||at-lastSnapshotRequestAt<300000)){scheduleSnapshot();return;}
   lastSnapshotRequestAt=at;snapshotRequests++;
   const payload=JSON.stringify({pushing:{sequence_id:String(snapshotRequests),command:'pushall',version:1,push_target:1}});
   try{client.publish(`device/${c.serial}/request`,payload,{qos:0,retain:false},error=>{
    if(error&&!closed&&generation===current&&checkExpiry())onError('snapshot_request_failed');
   });}catch{if(!closed&&generation===current)onError('snapshot_request_failed');}
  },wait);
  snapshotTimer?.unref?.();
 }
 function armExpiry(){
  if(!checkExpiry()||accessExpiresAt===null)return;
  // setTimeout has a signed-32-bit limit. Long-lived tokens re-arm locally;
  // a clock adjustment cannot silently leave expiry checking disabled.
  expiryTimer=setTimer(()=>{expiryTimer=null;if(checkExpiry())armExpiry();},Math.max(1,Math.min(0x7fffffff,accessExpiresAt-clock()-30000)));
  expiryTimer?.unref?.();
 }
 let backoff=30000;
 client.on('reconnect',()=>{if(!checkExpiry())return;state='connecting';if(client.options)client.options.reconnectPeriod=backoff=Math.min(300000,backoff*2);});
 client.on('connect',()=>{
  if(!checkExpiry())return;
  backoff=30000;if(client.options)client.options.reconnectPeriod=backoff;
  invalidate();const current=generation;subscribing=true;state='subscribing';
  client.subscribe(topic,{qos:0},(err,granted)=>{
   if(!checkExpiry()||generation!==current)return;
   if(err||!Array.isArray(granted)||!granted.some(g=>g.topic===topic&&g.qos===0)){terminate('subscription_failed','subscription_failed');return;}
   subscribed=true;subscribing=false;state='connected';
   const pending=pendingReport;pendingReport=null;if(pending)accept(pending);scheduleSnapshot();
  });
 });
 client.on('message',(incoming,payload,packet)=>{
  if(!checkExpiry()||incoming!==topic||packet?.retain||payload.length>262144)return;
  // MQTT.js can emit the first PUBLISH before its SUBACK promise callback.
  // Keep at most one bounded report, valid only for the current connection.
  if(!subscribed){if(subscribing)pendingReport=Buffer.from(payload);return;}
  accept(payload);
 });
 client.on('close',()=>{if(!closed){state='disconnected';invalidate();}});
 client.on('error',error=>{
  if(!checkExpiry())return;
  if(permanentConnectionFailure(error))terminate('connection_rejected','connection_rejected',[4,5,0x86,0x87,0x8c].includes(error?.code));
  else{state='disconnected';invalidate();onError('connection_failed');}
 });
 armExpiry();
 return {snapshot:()=>{checkExpiry();const snap=model.snapshot();if(!snap.available)scheduleSnapshot();return snap;},close,client,checkExpiry,status:()=>{checkExpiry();return {state,subscribed,requiresAuthorization,accessExpiresAt,readOnly:true,...(requestSnapshot?{snapshotRequests}:{})};}};
}
export async function runCloudMonitor({configFile,durationMs=0,reportFile,fetcher=fetch,connect,clock=Date.now,intervalMs=10000,eventDelayMs=250,timeoutMs=8000,onDiagnostic=()=>{},setTimer=setTimeout,clearTimer=clearTimeout}={}){
 if(!Number.isSafeInteger(durationMs)||durationMs<0||durationMs>86400000)throw Error('invalid_duration');
 const c=readCloudConfig(configFile,{clock});await verifyCloudAccount(c,{fetcher,clock});if(!connect)connect=(await import('mqtt')).connect;
 let received=0,stopping=false,dirty=false,flushing=false,eventTimer,timer,interval,stopPromise,finish;
 const diagnostics={},done=new Promise(resolve=>{finish=resolve;});
 const diagnostic=code=>{diagnostics[code]=(diagnostics[code]||0)+1;onDiagnostic(code);};
 const schedule=()=>{if(stopping)return;dirty=true;if(!flushing&&!eventTimer)eventTimer=setTimeout(drain,eventDelayMs);};
 const drain=async()=>{eventTimer=null;if(stopping)return;flushing=true;dirty=false;await relay.tick();flushing=false;if(dirty)schedule();};
 const observer=observeBambu(connect,c,{clock,setTimer,clearTimer,onState:()=>{received++;schedule();},onError:code=>{diagnostic(code);if(['subscription_failed','connection_rejected','cloud_login_expired'].includes(code))queueMicrotask(()=>void stop(code));}});
 const relay=new RelayClient(c,{snapshot:()=>observer.snapshot(),fetcher,clock,timeoutMs,onResult:r=>{diagnostic(r.code);if(r.permanent)queueMicrotask(()=>void stop(r.code));}});
 function stop(reason='stopped'){
  if(stopPromise)return stopPromise;stopping=true;clearInterval(interval);clearTimeout(timer);clearTimeout(eventTimer);
  const finalSnapshot=observer.snapshot();observer.close();
  stopPromise=(async()=>{
   // Finish an in-flight send before marking unavailable, so a late response
   // cannot restore availability after a graceful shutdown.
   if(relay.pending)await relay.pending;
   if(!relay.blocked)await relay.tick();relay.stop();
   const report={at:new Date(clock()).toISOString(),reason,received,diagnostics,lastAvailable:finalSnapshot.available,phase:finalSnapshot.data?.state??null,progress:finalSnapshot.data?.progress??null,access:observer.status(),readOnly:true,printerCommands:0};
   try{if(reportFile){writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n',{mode:0o600});chmodSync(reportFile,0o600);}}
   finally{process.off('SIGINT',signalStop);process.off('SIGTERM',signalStop);finish(report);}
   return report;
  })();return stopPromise;
 }
 const signalStop=()=>void stop();process.once('SIGINT',signalStop);process.once('SIGTERM',signalStop);
 interval=setInterval(()=>void relay.tick(),intervalMs);if(durationMs)timer=setTimeout(()=>void stop('probe_finished'),durationMs);
 schedule();return {stop,observer,relay,done};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){runCloudMonitor({configFile:process.env.AIA_BAMBU_CLOUD_CONFIG,durationMs:Number(process.env.AIA_BAMBU_PROBE_MS||0),reportFile:process.env.AIA_BAMBU_REPORT}).then(async m=>{console.log('Consulta da nuvem Bambu iniciada, somente leitura.');const r=await m.done;console.log(r.reason==='cloud_login_expired'?'O acesso Bambu venceu. Conecte a conta novamente; nenhum novo acesso foi tentado.':'Consulta encerrada: '+r.reason);if(['subscription_failed','connection_rejected','central_access_rejected','cloud_login_expired'].includes(r.reason))process.exitCode=2;}).catch(e=>{console.error(e?.message==='cloud_login_expired'?'O acesso Bambu venceu. Conecte a conta novamente.':'Não consegui iniciar a consulta. Confira o acesso privado à conta Bambu.');process.exitCode=1;});}
