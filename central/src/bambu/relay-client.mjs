import {randomUUID} from 'node:crypto';
// Only fresh snapshots are sent, never a historical queue after reconnect.
export class RelayClient {
 constructor({centralUrl,relayToken},{snapshot,fetcher=fetch,clock=Date.now,timeoutMs=8000,onResult=()=>{}}){Object.assign(this,{centralUrl,relayToken,snapshot,fetcher,clock,timeoutMs,onResult});this.boot=randomUUID();this.sequence=0;this.pending=null;this.stopped=false;this.blocked=false;}
 async tick(){
  if(this.stopped||this.blocked||!this.centralUrl)return {skipped:true};if(this.pending)return this.pending;
  this.pending=this.send();try{return await this.pending;}finally{this.pending=null;}
 }
 async send(){
  const snapshot=this.snapshot(),input={boot:this.boot,sequence:++this.sequence,observedAt:snapshot.observedAt??this.clock(),available:snapshot.available===true,...(snapshot.available?{data:snapshot.data}:{})};
  this.abort=new AbortController();const timer=setTimeout(()=>this.abort.abort(),this.timeoutMs);let result;
  try{
   const response=await this.fetcher(new URL('/v2/peripherals/printer',this.centralUrl),{method:'POST',redirect:'error',signal:this.abort.signal,headers:{Authorization:'Bearer '+this.relayToken,'Content-Type':'application/json'},body:JSON.stringify(input)});
   await response.body?.cancel();
   if([401,403].includes(response.status)){this.blocked=true;result={ok:false,code:'central_access_rejected',permanent:true};}
   else if(response.status===409)result={ok:false,code:'central_report_rejected'};
   else if(!response.ok)result={ok:false,code:'central_unavailable'};
   else result={ok:true,code:'central_updated',available:input.available};
  }catch{result={ok:false,code:this.stopped?'stopped':'central_unreachable'};}
  finally{clearTimeout(timer);}
  if(!this.stopped)this.onResult(result);return result;
 }
 stop(){this.stopped=true;this.abort?.abort();}
}
