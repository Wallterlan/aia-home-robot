import {PCMResampler} from './lab-audio.mjs';
class AIAMicrophone extends AudioWorkletProcessor {
  constructor(){super();this.converter=new PCMResampler(sampleRate);this.count=0;this.sum=0;}
  process(inputs,outputs){
    const input=inputs[0]?.[0];
    if(input){for(const value of input){this.sum+=value*value;this.count++;}
      for(const chunk of this.converter.push(input)){this.port.postMessage({pcm:chunk.buffer,rms:Math.sqrt(this.sum/Math.max(1,this.count))},[chunk.buffer]);this.sum=0;this.count=0;}
    }
    // Silent sink keeps capture processing active without monitoring the microphone.
    for(const channels of outputs)for(const channel of channels)channel.fill(0);
    return true;
  }
}
registerProcessor('aia-microphone',AIAMicrophone);
