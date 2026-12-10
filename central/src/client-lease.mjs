// The client measures validity from REQUEST START, not response arrival.
// Every microphone capture and audio block must be gated by permits().
export class ClientLease {
  constructor(clock=()=>performance.now()){this.clock=clock;this.until=0;this.connection=null;this.generation=null;this.boot=null;this.session=null;this.lastRequest=-Infinity;this.lastClock=-Infinity;}
  now(){const now=this.clock();if(!Number.isFinite(now)||now<this.lastClock){this.stop();return Infinity;}this.lastClock=now;return now;}
  accept(state,requestStarted){
    const now=this.now();if(!Number.isFinite(now)||!Number.isFinite(requestStarted)||requestStarted>now||requestStarted<=this.lastRequest)return false;
    if(!Number.isSafeInteger(state.generation)||state.generation<1||!Number.isFinite(state.leaseMs)||state.leaseMs<0||state.leaseMs>30000){this.stop();return false;}
    if(this.boot===state.boot&&this.session===state.session&&state.generation<this.generation)return false;
    this.lastRequest=requestStarted;
    this.connection=state.connection;this.generation=state.generation;this.boot=state.boot;this.session=state.session;
    this.until=state.mode==='active'&&Number.isFinite(state.leaseMs)&&state.leaseMs>=0?requestStarted+state.leaseMs-200:0;
    return this.permits();
  }
  permits(){return this.now()<this.until;}
  stop(){this.until=0;}
}
