// Streaming resampling preserves fractional sample boundaries across worklet blocks.
export class PCMResampler {
  constructor(inputRate,outputRate=24000,chunkSize=960){
    this.ratio=inputRate/outputRate;this.chunkSize=chunkSize;this.remaining=this.ratio;this.sum=0;this.chunk=[];
  }
  push(samples){
    const result=[];
    for(const raw of samples){let fraction=1;const sample=Math.max(-1,Math.min(1,Number.isFinite(raw)?raw:0));
      while(fraction>1e-9){const take=Math.min(fraction,this.remaining);this.sum+=sample*take;fraction-=take;this.remaining-=take;
        if(this.remaining<1e-9){const value=this.sum/this.ratio;this.chunk.push(Math.round(value*(value<0?32768:32767)));this.sum=0;this.remaining=this.ratio;
          if(this.chunk.length===this.chunkSize){result.push(Int16Array.from(this.chunk));this.chunk=[];}
        }
      }
    }
    return result;
  }
}
export class PCMPlayer {
  constructor(context,destination,onDrained=()=>{}){this.context=context;this.destination=destination;this.onDrained=onDrained;this.nodes=new Set();this.turn=0;this.next=0;this.ended=false;}
  reset(turn){for(const node of this.nodes){node.onended=null;try{node.stop();}catch{}node.disconnect();}this.nodes.clear();this.next=0;this.turn=turn;this.ended=false;}
  append(turn,samples){
    if(turn!==this.turn)return false;
    if(!samples.length||samples.length>24000*60)throw new Error('Áudio inválido.');
    const now=this.context.currentTime;
    if(this.next-now>60)throw new Error('Reprodução atrasada.');
    const buffer=this.context.createBuffer(1,samples.length,24000),channel=buffer.getChannelData(0);
    for(let i=0;i<samples.length;i++)channel[i]=samples[i]/32768;
    const source=this.context.createBufferSource();source.buffer=buffer;source.connect(this.destination);
    const start=Math.max(now+.065,this.next);this.next=start+buffer.duration;this.nodes.add(source);
    source.onended=()=>{source.disconnect();this.nodes.delete(source);if(this.turn===turn&&this.ended&&!this.nodes.size)this.onDrained(turn);};
    source.start(start);return true;
  }
  finish(turn){if(turn!==this.turn)return;this.ended=true;if(!this.nodes.size)this.onDrained(turn);}
  get playing(){return this.nodes.size>0;}
}
