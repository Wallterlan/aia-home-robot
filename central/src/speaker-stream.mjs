import {SAMPLE_RATE,MAX_OUTPUT_BYTES} from './audio.mjs';

// Same target/boost/ceiling as speaker-v1, now with a bounded lookahead.
// Process fixed 20ms frames so network packet boundaries never affect gain.
export class SpeakerStream {
  constructor(){this.pending=Buffer.alloc(0);this.bytes=0;this.started=false;this.ended=false;this.energy=0;this.active=0;this.gain=1;}
  estimate(pcm){let energy=0,count=0;for(let at=0;at<pcm.length;at+=960){let e=0;const end=Math.min(at+960,pcm.length);for(let i=at;i<end;i+=2)e+=pcm.readInt16LE(i)**2;if(Math.sqrt(e/((end-at)/2))>=350){energy+=e;count+=(end-at)/2;}}return{energy,count};}
  boost(energy,count){return count?Math.min(6,Math.max(1,12000/Math.sqrt(energy/count))):1;}
  push(chunk){
    if(this.ended||!Buffer.isBuffer(chunk)||!chunk.length||chunk.length%2||this.bytes+chunk.length>MAX_OUTPUT_BYTES)throw new Error('Trecho de voz inválido.');
    this.bytes+=chunk.length;this.pending=Buffer.concat([this.pending,chunk]);
    return this.drain(false);
  }
  finish(){if(this.ended||!this.bytes)throw new Error('Fluxo de voz vazio ou encerrado.');this.ended=true;return this.drain(true);}
  drain(final){
    const output=[];
    if(!this.started){
      if(!final&&this.pending.length<10560)return output; // 200ms estimate + 20ms lookahead.
      const e=this.estimate(this.pending.subarray(0,9600));this.gain=this.boost(e.energy,e.count);this.started=true;
    }
    while(this.pending.length>=(final?2:1920)){
      const bytes=Math.min(960,this.pending.length),count=bytes/2;
      const e=this.estimate(this.pending.subarray(0,bytes));this.energy+=e.energy;this.active+=e.count;
      const boost=this.boost(this.energy,this.active),look=Math.min(this.pending.length/2,count+480);
      const gains=new Float32Array(look),attack=1-Math.exp(-1/(SAMPLE_RATE*.005)),release=1-Math.exp(-1/(SAMPLE_RATE*.050));
      let next=boost;
      for(let i=look-1;i>=0;i--){const peak=Math.abs(this.pending.readInt16LE(i*2));const limit=peak?Math.min(boost,30000/peak):boost;next=Math.min(limit,next+(boost-next)*attack);gains[i]=next;}
      const frame=Buffer.alloc(bytes);
      for(let i=0;i<count;i++){this.gain=Math.min(gains[i],this.gain+(boost-this.gain)*release);const sample=Math.round(this.pending.readInt16LE(i*2)*this.gain);frame.writeInt16LE(Math.max(-30000,Math.min(30000,sample)),i*2);}
      output.push(frame);this.pending=this.pending.subarray(bytes);
    }
    return output;
  }
}
