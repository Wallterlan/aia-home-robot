import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,access,mkdir,writeFile,readdir} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
const exec=promisify(execFile), here=dirname(fileURLToPath(import.meta.url));
const core='/usr/lib/aarch64-linux-gnu/libretro/mgba_libretro.so';
export function createNativeMedia({root=join(homedir(),'aia-games'),run=spawn,execute=exec,controller=hasController,checkAccess=access}={}){
 let process=null,gameId=null,orientation='landscape',busy=false,lastError=null,restore=Promise.resolve();
 const env={...globalThis.process.env,XDG_RUNTIME_DIR:globalThis.process.env.XDG_RUNTIME_DIR||`/run/user/${globalThis.process.getuid?.()}`,WAYLAND_DISPLAY:globalThis.process.env.WAYLAND_DISPLAY||'wayland-0'};
 async function rotate(mode){
  if(!['portrait','landscape'].includes(mode))throw Error('Orientação inválida.');
  await execute('/usr/bin/python3',[join(here,'display.py'),mode],{env,timeout:8000,maxBuffer:16384});orientation=mode;
 }
 async function status(){
  let installed=true;try{await checkAccess('/usr/bin/retroarch');await checkAccess(core);}catch{installed=false;}
  return {installed,running:!!process,gameId,orientation,busy,controller:await controller(),lastError};
 }
 async function launch(id){
  if(busy||process)throw Error('Já há um jogo em andamento.');busy=true;lastError=null;
  try{
   await restore;
   if(!/^gba-[a-f0-9]{16}$/.test(id||''))throw Error('Jogo inválido.');
   const catalog=JSON.parse(await readFile(join(root,'launch.json'),'utf8'));
   const game=catalog.games.find(g=>g.id===id);
   if(!game||game.headerValid!==true)throw Error('Este arquivo está separado para revisão.');
   const rom=resolve(root,game.path);if(!rom.startsWith(resolve(root,'roms')+'/'))throw Error('Arquivo inválido.');
   await checkAccess(rom);await checkAccess(core);
   if(!await controller())throw Error('Conecte o controle antes de abrir o jogo.');
   await mkdir(join(root,'saves'),{recursive:true});await mkdir(join(root,'states'),{recursive:true});
   const config=join(root,'retroarch-aia.cfg');
   await writeFile(config,`video_driver = "gl"\nvideo_context_driver = "wayland"\nvideo_fullscreen = "true"\nvideo_vsync = "true"\nvideo_threaded = "false"\naudio_driver = "pulse"\naudio_latency = "96"\nmenu_driver = "rgui"\nmenu_pause_libretro = "true"\nmenu_pointer_enable = "true"\ninput_joypad_driver = "udev"\ninput_autodetect_enable = "true"\ninput_menu_toggle_gamepad_combo = "4"\ninput_exit_emulator = "escape"\nconfig_save_on_exit = "false"\nnetwork_cmd_enable = "false"\nstdin_cmd_enable = "true"\nplaylist_directory = "${join(root,'playlists')}"\nsavefile_directory = "${join(root,'saves')}"\nsavestate_directory = "${join(root,'states')}"\nsavestate_auto_save = "true"\nsavestate_auto_load = "true"\nautosave_interval = "10"\n`);
   await rotate('landscape');
   const child=run('/usr/bin/retroarch',['--config',config,'--libretro',core,rom],{env,stdio:['pipe','ignore','ignore']});
   process=child;gameId=id;
   child.stdin.on('error',()=>{});
   let timer;
   const ended=()=>{clearInterval(timer);if(process!==child)return;process=null;gameId=null;restore=rotate('portrait').catch(()=>{lastError='Não foi possível voltar à vertical.';});};
   child.once('exit',ended);child.once('error',e=>{lastError='Não foi possível abrir o RetroArch.';ended();});
   let missing=0;
   timer=setInterval(async()=>{if(process!==child)return;if(await controller()){missing=0;return;}if(++missing===1)child.stdin.write('PAUSE\n');if(missing>=5){clearInterval(timer);lastError='Controle desconectado; o jogo foi encerrado.';await stop();}},1000);timer.unref();
   await new Promise((res,rej)=>{child.once('spawn',res);child.once('error',rej);});
   return {ok:true,gameId:id};
  }catch(e){if(!process)await rotate('portrait').catch(()=>{});throw e;}finally{busy=false;}
 }
 async function stop(){
  const child=process;if(!child){await restore;return;}
  child.stdin.write('QUIT\n');
  await new Promise((resolve,reject)=>{const t=setTimeout(()=>child.kill('SIGTERM'),3000),limit=setTimeout(()=>{lastError='O emulador não confirmou o encerramento.';reject(Error(lastError));},8000);const done=()=>{clearTimeout(t);clearTimeout(limit);resolve();};child.once('exit',done);if(child.exitCode!==null)done();});
  await restore;
 }
 async function setOrientation(mode){if(process||busy)throw Error('Encerre o jogo antes de girar a tela.');busy=true;try{await restore;await rotate(mode);return {ok:true,orientation};}finally{busy=false;}}
 return {status,launch,stop,setOrientation};
}
async function hasController(){
 try{const names=await readdir('/sys/class/input');for(const n of names.filter(n=>/^js\d+$/.test(n))){const name=await readFile('/sys/class/input/'+n+'/device/name','utf8');if(name.trim())return true;}}catch{}return false;
}
