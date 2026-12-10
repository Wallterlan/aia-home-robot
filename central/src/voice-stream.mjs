import {SpeakerStream} from './speaker-stream.mjs';
export const STREAM_TYPE='application/x-aia-pcm-stream';
export const STREAM_PROFILE='speaker-stream-v1';
export const STREAM_MAGIC=Buffer.from('AIASTR01');
export function crcUpdate(crc,bytes){for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return crc>>>0;}
export function frame(pcm){if(!pcm.length||pcm.length>4096||pcm.length%2)throw new Error('Bloco inválido.');const h=Buffer.alloc(4);h.writeUInt32LE(pcm.length);return Buffer.concat([h,pcm]);}
export function trailer(bytes,crc){const b=Buffer.alloc(12);b.writeUInt32LE(bytes,4);b.writeUInt32LE((crc^0xffffffff)>>>0,8);return b;}
async function write(res,bytes,signal){
  signal?.throwIfAborted();if(res.destroyed)throw new Error('Cabeça desconectada.');
  if(res.write(bytes))return;
  await new Promise((resolve,reject)=>{
    const clean=()=>{res.off('drain',drain);res.off('close',closed);res.off('error',closed);signal?.removeEventListener('abort',closed);};
    const drain=()=>{clean();resolve();},closed=()=>{clean();reject(new Error('Envio de voz interrompido.'));};
    res.once('drain',drain);res.once('close',closed);res.once('error',closed);signal?.addEventListener('abort',closed,{once:true});
    if(signal?.aborted||res.destroyed)closed();
  });
}
function timingHeader(timing){
  if(!timing)return {};
  // Only fixed metric names and finite durations reach the header. No text,
  // transcript, provider metadata, or wall-clock timestamps are included.
  const values=[['transcribe',timing.transcribeMs],['answer',timing.answerMs],
    ['tts_first',typeof timing.ttsStartedAt==='number'?performance.now()-timing.ttsStartedAt:NaN]];
  if(values.some(([,value])=>typeof value!=='number'||!Number.isFinite(value)||value<0||value>Number.MAX_SAFE_INTEGER))return {};
  return {'Server-Timing':values.map(([name,value])=>`${name};dur=${Math.round(value)}`).join(', ')};
}
export async function writeVoiceStream(res,generate,headers,signal,{timing,keepAlive=false}={}){
  const gain=new SpeakerStream();let bytes=0,crc=0xffffffff,firstPacketAt=null;
  const emit=async pcm=>{
    if(firstPacketAt===null){
      // HTTP/1.0-compatible close-delimited response. Application frames below
      // provide the explicit successful terminator; EOF alone is never success.
      // Opt-in only: legacy clients keep their existing close-delimited body.
      // Chunked framing is required to delimit HTTP on a reusable connection.
      res.useChunkedEncodingByDefault=keepAlive;
      const transport=keepAlive?{'Connection':'keep-alive','Transfer-Encoding':'chunked','Keep-Alive':'timeout=35','X-AIA-Connection':'keep-alive-v1'}:{'Connection':'close'};
      res.writeHead(200,{'Content-Type':STREAM_TYPE,'Cache-Control':'no-store',...transport,'X-Content-Type-Options':'nosniff','X-C3-Playback':STREAM_PROFILE,...headers,...timingHeader(timing)});
      res.flushHeaders();firstPacketAt=Date.now();await write(res,STREAM_MAGIC,signal);
    }
    crc=crcUpdate(crc,pcm);bytes+=pcm.length;await write(res,frame(pcm),signal);
  };
  try{
    const generated=await generate(async chunk=>{for(const pcm of gain.push(chunk))await emit(pcm);});
    for(const pcm of gain.finish())await emit(pcm);
    await write(res,trailer(bytes,crc),signal);res.end();
    return{bytes,firstPacketAt,generated};
  }catch(error){
    if(res.headersSent&&!res.destroyed&&!res.writableEnded){const failed=Buffer.alloc(4,255);res.end(failed);}
    throw error;
  }
}
