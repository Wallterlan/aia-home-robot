import {randomBytes} from 'node:crypto';
import {writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const directory=fileURLToPath(new URL('../',import.meta.url));
const data=resolve(directory,'data');
mkdirSync(data,{recursive:true,mode:0o700});
const text=[
  '# Generated locally. Contains private credentials: do not share or commit.',
  'C3_HOST=127.0.0.1',
  'C3_PORT=8787',
  'C3_PROVIDER=mock',
  `C3_DATA_DIR=${JSON.stringify(data)}`,
  `C3_DEVICE_TOKEN=${randomBytes(32).toString('base64url')}`,
  `AIA_ADMIN_TOKEN=${randomBytes(32).toString('base64url')}`,
  'C3_TIMEZONE=America/Fortaleza',
  'OPENAI_VOICE=marin',''
].join('\n');
try{
  writeFileSync(resolve(directory,'.env'),text,{flag:'wx',mode:0o600});
  console.log('Local mock configuration created. No accounts, microphones or devices enabled.');
}catch(error){
  if(error.code==='EEXIST'){
    console.error('Configuration already exists; it was left unchanged.');
    process.exitCode=1;
  }else throw error;
}

