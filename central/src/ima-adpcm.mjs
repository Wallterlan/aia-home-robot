// AIA IMA ADPCM24 v1: mono, 24 kHz, independent blocks. Not a WAV container.
// Only transport is compressed; microphone PCM format and playback stay PCM.
export const PROFILE='ima-adpcm24-v1';
export const INPUT_TYPE='application/x-aia-adpcm';
export const MAGIC=Buffer.from('AIAADP01');
export const BLOCK_SAMPLES=960;
export const BLOCK_HEADER_BYTES=10;
export const MAX_BLOCK_BYTES=494;
const STEPS=[7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,29794,32767];
const INDICES=[-1,-1,-1,-1,2,4,6,8,-1,-1,-1,-1,2,4,6,8];
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
const ensure=(ok,code)=>{if(!ok)throw Error(code);};
export function crcUpdate(crc,bytes){for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return crc>>>0;}
export const crc32=bytes=>(crcUpdate(0xffffffff,bytes)^0xffffffff)>>>0;
function advance(code,predictor,index){
  const step=STEPS[index];let delta=step>>>3;
  if(code&4)delta+=step;if(code&2)delta+=step>>>1;if(code&1)delta+=step>>>2;
  return [clamp(predictor+((code&8)?-delta:delta),-32768,32767),clamp(index+INDICES[code],0,88)];
}
export function estimateInitialIndex(pcm){
  ensure(Buffer.isBuffer(pcm)&&pcm.length>=2&&!(pcm.length&1),'adpcm_pcm');
  if(pcm.length<4)return 0;
  const delta=Math.abs(pcm.readInt16LE(2)-pcm.readInt16LE(0));
  let index=0;while(index<88&&STEPS[index]<delta)index++;return index;
}
export function encodeBlock(pcm,{index=0,sequence=0}={}){
  ensure(Buffer.isBuffer(pcm)&&pcm.length>=2&&pcm.length<=BLOCK_SAMPLES*2&&!(pcm.length&1),'adpcm_pcm');
  ensure(Number.isInteger(index)&&index>=0&&index<=88,'adpcm_index');
  ensure(Number.isInteger(sequence)&&sequence>=0&&sequence<=0xffffffff,'adpcm_sequence');
  const samples=pcm.length/2,nibbles=samples-1;
  const out=Buffer.alloc(BLOCK_HEADER_BYTES+Math.ceil(nibbles/2)+4),decoded=Buffer.alloc(pcm.length);
  let predictor=pcm.readInt16LE(0);
  out.writeInt16LE(predictor,0);out[2]=index;out[3]=0;out.writeUInt16LE(samples,4);out.writeUInt32LE(sequence,6);
  decoded.writeInt16LE(predictor,0);
  for(let n=1;n<samples;n++){
    const step=STEPS[index];let delta=pcm.readInt16LE(n*2)-predictor,code=delta<0?8:0;
    delta=Math.abs(delta);
    if(delta>=step){code|=4;delta-=step;}
    if(delta>=(step>>>1)){code|=2;delta-=step>>>1;}
    if(delta>=(step>>>2))code|=1;
    [predictor,index]=advance(code,predictor,index);
    const nibble=n-1;out[BLOCK_HEADER_BYTES+(nibble>>>1)]|=code<<((nibble&1)*4);
    decoded.writeInt16LE(predictor,n*2);
  }
  out.writeUInt32LE(crc32(decoded),out.length-4);
  return {block:out,decoded,index,sequence};
}
export function decodeBlock(block,{expectedSequence}={}){
  ensure(Buffer.isBuffer(block)&&block.length>=14&&block.length<=MAX_BLOCK_BYTES,'adpcm_block_size');
  let predictor=block.readInt16LE(0),index=block[2];const samples=block.readUInt16LE(4),sequence=block.readUInt32LE(6);
  ensure(index<=88&&block[3]===0,'adpcm_block_state');
  ensure(samples>=1&&samples<=BLOCK_SAMPLES,'adpcm_sample_count');
  ensure(block.length===BLOCK_HEADER_BYTES+Math.ceil((samples-1)/2)+4,'adpcm_block_size');
  ensure(expectedSequence===undefined||sequence===expectedSequence,'adpcm_sequence');
  if((samples-1)&1)ensure((block[block.length-5]&0xf0)===0,'adpcm_padding');
  const decoded=Buffer.alloc(samples*2);decoded.writeInt16LE(predictor,0);
  for(let n=1;n<samples;n++){
    const nibble=n-1,code=(block[BLOCK_HEADER_BYTES+(nibble>>>1)]>>>((nibble&1)*4))&15;
    [predictor,index]=advance(code,predictor,index);decoded.writeInt16LE(predictor,n*2);
  }
  ensure(crc32(decoded)===block.readUInt32LE(block.length-4),'adpcm_block_crc');
  return {pcm:decoded,index,sequence,samples};
}
const le32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
export function maxWireBytes(maxPcmBytes){
  ensure(Number.isSafeInteger(maxPcmBytes)&&maxPcmBytes>=2&&!(maxPcmBytes&1)&&maxPcmBytes<=0xffffffff,'adpcm_limit');
  return 20+Math.ceil(maxPcmBytes/(BLOCK_SAMPLES*2))*(4+MAX_BLOCK_BYTES);
}
export class CompactEncoder {
  constructor(maxPcmBytes){this.limit=maxPcmBytes;maxWireBytes(maxPcmBytes);this.used=0;this.index=null;this.sequence=0;this.crc=0xffffffff;this.pending=Buffer.alloc(0);this.started=false;this.done=false;}
  push(pcm){
    ensure(!this.done&&Buffer.isBuffer(pcm)&&!(pcm.length&1)&&this.used+pcm.length<=this.limit,'adpcm_input_limit');
    if(!pcm.length)return [];
    this.used+=pcm.length;this.pending=Buffer.concat([this.pending,pcm]);const out=[];
    if(!this.started){this.started=true;out.push(MAGIC);}
    while(this.pending.length>=BLOCK_SAMPLES*2){out.push(this.block(this.pending.subarray(0,BLOCK_SAMPLES*2)));this.pending=this.pending.subarray(BLOCK_SAMPLES*2);}
    return out;
  }
  block(pcm){
    const encoded=encodeBlock(pcm,{index:this.index??estimateInitialIndex(pcm),sequence:this.sequence++});
    this.index=encoded.index;this.crc=crcUpdate(this.crc,encoded.decoded);
    return Buffer.concat([le32(encoded.block.length),encoded.block]);
  }
  finish(){
    ensure(!this.done&&this.started&&this.used,'adpcm_empty_or_closed');this.done=true;
    const out=[];if(this.pending.length)out.push(this.block(this.pending));this.pending=Buffer.alloc(0);
    out.push(Buffer.concat([le32(0),le32(this.used),le32((this.crc^0xffffffff)>>>0)]));return out;
  }
}

// This input helper does not return partial PCM. STT only receives the final
// validated buffer, after magic, every block and the successful trailer.
export function decodeCompact(body,{maxPcmBytes}={}){
  const maxWire=maxWireBytes(maxPcmBytes);
  ensure(Buffer.isBuffer(body)&&body.length>=20&&body.length<=maxWire,'adpcm_wire_limit');
  ensure(body.subarray(0,8).equals(MAGIC),'adpcm_magic');
  let at=8,used=0,sequence=0,crc=0xffffffff,short=false;const parts=[];
  while(true){
    ensure(at+4<=body.length,'adpcm_truncated');const size=body.readUInt32LE(at);at+=4;
    ensure(size!==0xffffffff,'adpcm_upstream');
    if(!size){
      ensure(used>0&&at+8===body.length,'adpcm_trailer_size');
      ensure(body.readUInt32LE(at)===used,'adpcm_total');
      ensure(body.readUInt32LE(at+4)===((crc^0xffffffff)>>>0),'adpcm_total_crc');
      return Buffer.concat(parts,used);
    }
    ensure(!short,'adpcm_short_not_final');
    ensure(size>=14&&size<=MAX_BLOCK_BYTES&&at+size<=body.length,'adpcm_block_size');
    const block=body.subarray(at,at+size);at+=size;
    // Check advertised decoded size before allocating or decoding a block.
    const samples=block.readUInt16LE(4);ensure(samples>=1&&samples<=BLOCK_SAMPLES&&used+samples*2<=maxPcmBytes,'adpcm_decoded_limit');
    const decoded=decodeBlock(block,{expectedSequence:sequence++});
    used+=decoded.pcm.length;crc=crcUpdate(crc,decoded.pcm);parts.push(decoded.pcm);short=decoded.samples<BLOCK_SAMPLES;
  }
}
export function encodeCompact(pcm){const encoder=new CompactEncoder(pcm.length);return Buffer.concat([...encoder.push(pcm),...encoder.finish()]);}
