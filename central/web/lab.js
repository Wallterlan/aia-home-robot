import {PCMPlayer} from '/lab-audio.mjs';
import {poses,createCanvasRenderer} from '/aia3d/animation.mjs';
const $=id=>document.getElementById(id);
let csrf='',socket=null,context=null,stream=null,source=null,capture=null,player=null,gain=null,analyser=null;
let startupTimer=null;
let state='paused',ready=false,starting=false,epoch=0,turn=0,started=0,reason='',previousAnswer=null;
let screenPixels=null,screenRevision=-1,animationTime=0,lastDraw=0;
const labels={paused:'Microfone desligado',connecting:'Preparando a conversa',listening:'Pode falar',hearing:'Estou ouvindo você',transcribing:'Entendendo sua frase',thinking:'Pensando',speaking:'AIA está falando'};
const hints={connecting:'Conectando a voz. Só um instante.',listening:'Continue naturalmente, sem dizer “Olá, AIA”.',hearing:'Pode terminar sua ideia com calma.',transcribing:'Esperando o fim da sua ideia.',thinking:'Estou preparando uma resposta.',speaking:'Você pode começar a falar para me interromper.',paused:'Sua voz só é enviada depois de iniciar.'};
function status(value,detail){state=value;document.body.dataset.state=value;$('status').textContent=labels[value]||value;$('detail').textContent=detail||hints[value]||'';}
function controls(){const active=!!socket&&socket.readyState===WebSocket.OPEN;$('start').disabled=starting||active;$('pause').disabled=!starting&&!active;$('interrupt').disabled=!ready;$('send').disabled=!ready;$('text').disabled=!ready;}
function send(event){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(event));}
function bubble(role,text){$('empty')?.remove();const div=document.createElement('div');div.className='bubble '+(role==='user'?'user':'assistant');const small=document.createElement('small');small.textContent=role==='user'?'Você':'AIA';const p=document.createElement('span');p.textContent=text;div.append(small,p);$('messages').append(div);while($('messages').children.length>60)$('messages').firstElementChild.remove();$('messages').scrollTop=$('messages').scrollHeight;return div;}
function markInterrupted(){if(previousAnswer){previousAnswer.classList.add('cut');if(!previousAnswer.querySelector('em')){const note=document.createElement('em');note.textContent='Fala interrompida';previousAnswer.append(note);}previousAnswer=null;}}
async function end(message='Microfone desligado. Retome quando quiser.'){
  epoch++;ready=false;starting=false;reason=message;clearTimeout(startupTimer);startupTimer=null;
  if(socket){const old=socket;socket=null;if(old.readyState===1){old.send(JSON.stringify({type:'stop'}));old.close();}else if(old.readyState===0)old.close();}
  stream?.getTracks().forEach(track=>track.stop());stream=null;
  if(capture){capture.port.onmessage=null;capture.disconnect();capture=null;}
  source?.disconnect();source=null;player?.reset(++turn);player=null;
  const old=context;context=null;gain=null;analyser=null;if(old&&old.state!=='closed')old.close().catch(()=>{});
  markInterrupted();$('level').style.width='0';$('start').textContent='Retomar conversa';status('paused',message);controls();
}
async function start(){
  if(starting||ready)return;starting=true;reason='';const own=++epoch;controls();status('connecting','Permita o microfone do Mac quando o navegador pedir.');
  startupTimer=setTimeout(()=>{if(own===epoch)end('O navegador ainda não liberou o áudio. Abra no Chrome, permita o microfone e clique em Retomar.');},30000);
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('Abra este laboratório no Chrome ou Safari do Mac para usar o microfone.');
    const audioContext=new AudioContext({latencyHint:'interactive',sampleRate:48000});context=audioContext;
    await audioContext.resume();if(own!==epoch)return;
    const input=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
    if(own!==epoch){input.getTracks().forEach(t=>t.stop());return;}
    stream=input;$('input-device').textContent='Microfone: '+(stream.getAudioTracks()[0].label||'padrão do Mac');stream.getAudioTracks()[0].onended=()=>{if(own===epoch)end('O microfone foi desconectado. Verifique a entrada do Mac.');};
    await audioContext.audioWorklet.addModule('/lab-worklet.js');if(own!==epoch)return;
    gain=audioContext.createGain();gain.gain.value=Number($('volume').value)/100;
    analyser=audioContext.createAnalyser();analyser.fftSize=256;gain.connect(analyser);analyser.connect(audioContext.destination);
    player=new PCMPlayer(audioContext,gain,playedTurn=>{previousAnswer=null;send({type:'played',turn:playedTurn});});
    player.reset(turn);
    source=audioContext.createMediaStreamSource(stream);capture=new AudioWorkletNode(audioContext,'aia-microphone');source.connect(capture);capture.connect(audioContext.destination);
    capture.port.onmessage=event=>{
      if(own!==epoch)return;
      $('level').style.width=Math.min(100,event.data.rms*600)+'%';
      if(!ready||socket?.readyState!==1)return;
      if(socket.bufferedAmount>192000)return end('A conexão atrasou. Retome para tentar novamente.');
      const suppress=$('echo-mode').checked&&(player?.playing||state==='speaking');
      socket.send(suppress?new ArrayBuffer(event.data.pcm.byteLength):event.data.pcm);
    };
    const stateResponse=await fetch('/api/state');if(!stateResponse.ok)throw new Error('Atualize a página para abrir uma sessão local.');csrf=(await stateResponse.json()).csrf;
    const response=await fetch('/api/lab/session',{method:'POST',headers:{'X-AIA-CSRF':csrf}}),ticket=await response.json();
    if(!response.ok)throw new Error(ticket.error||'Não consegui iniciar a sessão.');if(own!==epoch)return;
    const ws=new WebSocket(`ws://${location.host}/lab/socket?ticket=${encodeURIComponent(ticket.ticket)}`);socket=ws;
    ws.onopen=()=>{if(own!==epoch)return;controls();status('connecting');};
    ws.onmessage=event=>{
      if(own!==epoch)return;
      try{
        const e=JSON.parse(event.data);
        if(e.type==='ready'){clearTimeout(startupTimer);startupTimer=null;ready=true;starting=false;started=Date.now();controls();status('listening');}
        if(e.type==='state')status(e.state,e.detail);
        if(e.type==='clear'){turn=e.turn;player?.reset(turn);markInterrupted();}
        if(e.type==='transcript'){const node=bubble(e.role,e.text);if(e.role==='assistant')previousAnswer=node;refreshScreen();}
        if(e.type==='audio'&&e.turn===turn){const binary=atob(e.audio),pcm=new Int16Array(binary.length/2);for(let i=0;i<pcm.length;i++){const value=binary.charCodeAt(i*2)|(binary.charCodeAt(i*2+1)<<8);pcm[i]=value>32767?value-65536:value;}player?.append(e.turn,pcm);}
        if(e.type==='audio_end')player?.finish(e.turn);
        if(e.type==='error')end(e.message);
        if(e.type==='stopped')end(e.reason);
      }catch{end('Não consegui reproduzir a resposta. Retome a conversa.');}
    };
    ws.onerror=()=>{if(own===epoch)end('Não consegui conectar ao laboratório. Confira se o serviço está aberto.');};
    ws.onclose=()=>{if(own===epoch)end(reason||'Conexão encerrada. Clique em Retomar para continuar.');};
    audioContext.onstatechange=()=>{if(own===epoch&&ready&&audioContext.state!=='running')end('O áudio do navegador foi pausado. Clique em Retomar.');};
  }catch(error){if(own===epoch)end(error.name==='NotAllowedError'?'Permita o microfone nas configurações deste site e clique em Retomar.':error.message||'Não foi possível abrir o microfone.');}
}
$('start').onclick=start;$('pause').onclick=()=>end();$('interrupt').onclick=()=>{player?.reset(turn);markInterrupted();send({type:'interrupt'});};
$('text-form').onsubmit=event=>{event.preventDefault();const text=$('text').value.trim();if(text&&ready){send({type:'text',text});$('text').value='';}};
$('volume').oninput=()=>{$('volume-value').value=$('volume').value+'%';if(gain)gain.gain.setTargetAtTime(Number($('volume').value)/100,context.currentTime,.03);};
window.addEventListener('pagehide',()=>end('Página fechada.'));
// Mic stops immediately on navigation. No automatic background reconnection.
window.addEventListener('beforeunload',()=>{stream?.getTracks().forEach(track=>track.stop());send({type:'stop'});});
setInterval(()=>{if(ready){const seconds=Math.floor((Date.now()-started)/1000);$('timer').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');}},1000);

const face=$('face'),levels=new Float32Array(256);
let faceRenderer=null;
async function loadFace(){
  async function load(suffix){
    const loaded=await Promise.allSettled(poses.map(async name=>{
      const response=await fetch(`/aia3d/poses/${name}${suffix}.png`);
      if(!response.ok)throw new Error('Rosto indisponível');
      return createImageBitmap(await response.blob());
    }));
    if(loaded.some(r=>r.status==='rejected')){loaded.forEach(r=>{if(r.status==='fulfilled')r.value.close();});throw new Error('Poses indisponíveis');}
    return loaded.map(r=>r.value);
  }
  let bitmaps;
  try{bitmaps=await load('-hd');}catch{bitmaps=await load('');}
  faceRenderer=createCanvasRenderer(face,bitmaps);
}
function draw(time){
  requestAnimationFrame(draw);if(time-lastDraw<50)return;lastDraw=time;animationTime=time/1000;
  if(!faceRenderer)return;
  if(screenPixels){faceRenderer.drawPixels(screenPixels);return;}
  let mode=['thinking','transcribing'].includes(state)?'pensar':state==='hearing'?'piscar':'olhar';
  if(player?.playing&&analyser){analyser.getFloatTimeDomainData(levels);let sum=0;for(const v of levels)sum+=v*v;if(Math.sqrt(sum/levels.length)>.008)mode='falar';}
  faceRenderer.render(mode,animationTime);
}
let refreshing=false;
async function refreshScreen(){
  if(refreshing)return;refreshing=true;
  try{const r=await fetch('/api/state');if(!r.ok)return;const s=await r.json();csrf=s.csrf;
    $('profile').textContent=s.state.profiles.find(p=>p.id===s.activeId)?.name||'Sem perfil selecionado';
    if(s.screen.mode==='face'){screenPixels=null;screenRevision=s.screen.revision;return;}
    if(screenRevision!==s.screen.revision){const response=await fetch('/api/frame'),bytes=await response.arrayBuffer();if(bytes.byteLength!==115200)return;const pixels=new ImageData(240,240),data=new DataView(bytes);for(let i=0;i<57600;i++){const n=data.getUint16(i*2,true);pixels.data[i*4]=Math.round(((n>>11)&31)*255/31);pixels.data[i*4+1]=Math.round(((n>>5)&63)*255/63);pixels.data[i*4+2]=Math.round((n&31)*255/31);pixels.data[i*4+3]=255;}screenPixels=pixels;screenRevision=s.screen.revision;}
  }catch{}finally{refreshing=false;}
}
loadFace().catch(()=>status('paused','Não consegui carregar o rosto. Atualize a página.'));requestAnimationFrame(draw);refreshScreen();setInterval(refreshScreen,3000);controls();
