import {ClientLease} from './client-lease.mjs';

export function centralURL(value,{allowLoopback=false}={}){
  const url=new URL(value);
  if(url.username||url.password||url.search||url.hash||!['','/'].includes(url.pathname)||
     !(url.protocol==='https:'||(allowLoopback&&url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname))))throw Error('central_url_invalid');
  return url;
}
const identity=s=>s?[s.boot,s.connection,s.session,s.generation].join(':'):'';
const bounded=async(response,max)=>{const chunks=[];let size=0;for await(const b of response.body||[]){size+=b.length;if(size>max)throw Error('response_limit');chunks.push(b);}return Buffer.concat(chunks);};

// Runs on the trusted local Pi process, never in the browser. Does not load
// .env, obtain credentials, capture audio, scan Bluetooth or retry user actions.
export class DeviceSessionClient {
  constructor({url,token,device='pi',allowLoopback=false,fetcher=fetch,clock=()=>performance.now(),
    heartbeatMs=1200,timeoutMs=1800,automatic=true,ready=()=>true,
    onState=()=>{},onActive=async()=>{},quiesce=async()=>{},onFailure=()=>{}}){
    if(typeof token!=='string'||token.length<24||!['head','pi'].includes(device))throw Error('device_config_invalid');
    Object.assign(this,{url:centralURL(url,{allowLoopback}),token,device,fetcher,clock,heartbeatMs,timeoutMs,automatic,ready,onState,onActive,quiesce,onFailure});
    this.guard=new ClientLease(clock);this.state=null;this.phase='idle';this.sequence=0;this.closed=true;this.busy=false;this.timer=null;this.radioSeq=0;
  }
  headers(){return {Authorization:'Bearer '+this.token,'X-AIA-Connection':this.state?.connection||'','X-AIA-Session-Epoch':String(this.state?.generation||0)};}
  async control(path,body){
    const started=this.clock();
    const r=await this.fetcher(new URL(path,this.url),{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+this.token,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.any([this.life.signal,AbortSignal.timeout(this.timeoutMs)])});
    const bytes=await bounded(r,6144);if(!r.ok)throw Error('central_control_'+r.status);
    const state=JSON.parse(bytes);if(state.device!==this.device||!['active','standby'].includes(state.mode)||['boot','connection','session'].some(k=>typeof state[k]!=='string'||state[k].length>64)||!Number.isSafeInteger(state.generation))throw Error('central_state_invalid');
    return {state,started};
  }
  snapshot(){return this.state?{...this.state,mode:this.guard.permits()?'active':'standby',leaseMs:Math.max(0,this.guard.until-this.clock())}:null;}
  async quiet(reason){this.guard.stop();await this.quiesce(reason);}
  async apply({state,started}){
    if(this.closed)return;
    const previous=this.state,wasActive=this.guard.permits(),changed=identity(previous)!==identity(state);
    if(changed||(wasActive&&state.mode!=='active'))await this.quiet('session_changed');
    if(this.closed)return;
    this.state=state;
    const active=this.guard.accept(state,started);
    if(state.mode==='active'&&!active)throw Error('lease_arrived_expired');
    this.onState(this.snapshot());
    if(active&&(changed||!wasActive))await this.onActive(this.snapshot());
  }
  async start(){
    if(!this.closed)throw Error('client_already_started');
    this.closed=false;this.life=new AbortController();this.guard=new ClientLease(this.clock);this.sequence=0;this.state=null;this.phase='idle';
    try{await this.apply(await this.control('/v2/hello',{}));await this.pulse();}
    catch(e){await this.fail();throw e;}
    if(this.automatic){this.lastBeat=this.clock();this.timer=setInterval(()=>{
      if(this.closed)return;
      if(this.state?.mode==='active'&&!this.guard.permits()){void this.fail();return;}
      if(!this.busy&&this.clock()-this.lastBeat>=this.heartbeatMs){this.lastBeat=this.clock();void this.pulse().catch(()=>this.fail());}
    },75);this.timer.unref?.();}
    return this.snapshot();
  }
  async pulse(){
    if(this.closed||this.busy)return;this.busy=true;
    try{
      await this.apply(await this.control('/v2/heartbeat',{connection:this.state.connection,sequence:++this.sequence,ready:!!this.ready(),phase:this.phase}));
      const offer=this.state?.offer;if(!offer||this.closed)return;
      if(offer.source===this.device&&offer.stage==='offered'){
        // An offer can arrive after the user has started another turn. Keep
        // that turn intact and reconsider at the next listening boundary.
        if(!['idle','listening'].includes(this.phase))return;
        const generation=this.state.generation;await this.quiet('transfer_source');
        await this.apply(await this.control('/v2/release',{connection:this.state.connection,generation,offerId:offer.id,stopped:true}));
      }else if(offer.target===this.device&&offer.stage==='released'){
        await this.quiet('transfer_target');
        await this.apply(await this.control('/v2/accept',{connection:this.state.connection,offerId:offer.id}));
      }
    }finally{this.busy=false;}
  }
  async observe(rssi){
    if(this.closed||this.busy)return false;this.busy=true;
    try{await this.apply(await this.control('/v2/proximity',{connection:this.state.connection,rssi,sequence:++this.radioSeq}));return true;}finally{this.busy=false;}
  }
  async read(path){
    if(!['/v1/device/view','/v1/device/frame'].includes(path)||!this.guard.permits())throw Error('inactive_session');
    const generation=identity(this.state),r=await this.fetcher(new URL(path,this.url),{headers:this.headers(),redirect:'error',signal:AbortSignal.any([this.life.signal,AbortSignal.timeout(this.timeoutMs)])});
    const bytes=await bounded(r,path.endsWith('frame')?115200:16384);
    if(!r.ok||!this.guard.permits()||identity(this.state)!==generation)throw Error('session_changed');return {bytes,headers:r.headers};
  }
  async stop(){
    if(this.closed)return;
    this.closed=true;clearInterval(this.timer);this.life.abort();this.guard.stop();
    try{await this.quiesce('paused');}finally{this.onState(this.snapshot());}
    // Do not reconnect or replay pending speech. Server lease expires locally.
  }
  async fail(){if(this.closed)return;try{await this.stop();}catch{}this.onFailure('Conexão interrompida. Retome para reconectar.');}
}
