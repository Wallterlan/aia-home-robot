import {randomUUID} from 'node:crypto';
import {validateCloudConfig,verifyCloudAccount} from './bambu/cloud-account.mjs';
import {observeBambu} from './bambu/monitor.mjs';
// Optional account access remains only in this server process. It is never
// included in the head protocol, store, telemetry, status responses or logs.
export function createBambuCloud(raw,printer,{clock=Date.now,fetcher=fetch,connect,observe=observeBambu,setIntervalFn=setInterval,clearIntervalFn=clearInterval}={}) {
 let account=null,state='not_configured',requiresAuthorization=false,observer=null,timer=null,stopped=false,started=false;
 let sequence=0,lastTelemetryAt=null;const boot=randomUUID(),control=new AbortController();
 if(raw)try{
  if(typeof raw!=='string'||raw.length>16384||!printer)throw Error();
  const data=JSON.parse(raw);
  account=validateCloudConfig({region:data.region,serial:data.serial,username:data.username,authToken:data.authToken},{clock});state='prepared';
 }catch(e){state=e.message==='cloud_login_expired'?'access_expired':'configuration_invalid';requiresAuthorization=state==='access_expired';}
 const forward=(snap=observer?.snapshot())=>{
  if(!snap||stopped)return;
  try{printer.accept({boot,sequence:++sequence,observedAt:snap.observedAt??clock(),available:snap.available===true,...(snap.available?{data:snap.data}:{})});if(snap.available)lastTelemetryAt=snap.observedAt;}
  catch{state='telemetry_rejected';}
 };
 const error=code=>{
  if(stopped)return;
  state=code==='cloud_login_expired'?'access_expired':['cloud_access_rejected','connection_rejected','subscription_failed'].includes(code)?'access_rejected':code==='cloud_rate_limited'?'rate_limited':'unavailable';
  requiresAuthorization=state==='access_expired'||code==='cloud_access_rejected'||observer?.status?.().requiresAuthorization===true;
  if(['cloud_login_expired','cloud_access_rejected','connection_rejected','subscription_failed','cloud_rate_limited'].includes(code))clearIntervalFn(timer);
 };
 return {
  async start(){
   if(started||stopped||!account)return;started=true;state='checking_account';
   try{
    await verifyCloudAccount(account,{fetcher,clock,signal:control.signal});
    if(stopped)return;
    const dial=connect||(await import('mqtt')).connect;
    if(stopped)return;
    state='connecting';
    observer=observe(dial,account,{clock,requestSnapshot:true,onState:forward,onError:error});
    timer=setIntervalFn(()=>forward(),10000);timer.unref?.();
   }catch(e){if(!stopped)error(e.message);}
  },
  status(){
   const s=observer?.status?.();
   const terminal=['access_expired','access_rejected','rate_limited','configuration_invalid','telemetry_rejected'];
   return {configured:!!raw,state:terminal.includes(state)||stopped?state:s?.state||state,requiresAuthorization:requiresAuthorization||s?.requiresAuthorization===true,
    telemetryAvailable:!stopped&&observer?.snapshot().available===true,lastTelemetryAt,accessExpiresAt:s?.accessExpiresAt??null,snapshotRequests:s?.snapshotRequests??0,readOnly:true};
  },
  stop(){if(stopped)return;stopped=true;control.abort();clearIntervalFn(timer);observer?.close();state='stopped';},
 };
}
