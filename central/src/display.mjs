import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { id, bounded, normalize } from './state.mjs';

export const WIDTH=240, FRAME_BYTES=WIDTH*WIDTH*2;
const glyphs={
  ' ':['00000','00000','00000','00000','00000','00000','00000'],
  A:['01110','10001','10001','11111','10001','10001','10001'],B:['11110','10001','10001','11110','10001','10001','11110'],C:['01111','10000','10000','10000','10000','10000','01111'],D:['11110','10001','10001','10001','10001','10001','11110'],E:['11111','10000','10000','11110','10000','10000','11111'],F:['11111','10000','10000','11110','10000','10000','10000'],G:['01111','10000','10000','10111','10001','10001','01111'],H:['10001','10001','10001','11111','10001','10001','10001'],I:['11111','00100','00100','00100','00100','00100','11111'],J:['00111','00010','00010','00010','10010','10010','01100'],K:['10001','10010','10100','11000','10100','10010','10001'],L:['10000','10000','10000','10000','10000','10000','11111'],M:['10001','11011','10101','10101','10001','10001','10001'],N:['10001','11001','10101','10011','10001','10001','10001'],O:['01110','10001','10001','10001','10001','10001','01110'],P:['11110','10001','10001','11110','10000','10000','10000'],Q:['01110','10001','10001','10001','10101','10010','01101'],R:['11110','10001','10001','11110','10100','10010','10001'],S:['01111','10000','10000','01110','00001','00001','11110'],T:['11111','00100','00100','00100','00100','00100','00100'],U:['10001','10001','10001','10001','10001','10001','01110'],V:['10001','10001','10001','10001','10001','01010','00100'],W:['10001','10001','10001','10101','10101','10101','01010'],X:['10001','10001','01010','00100','01010','10001','10001'],Y:['10001','10001','01010','00100','00100','00100','00100'],Z:['11111','00001','00010','00100','01000','10000','11111'],
  '0':['01110','10001','10011','10101','11001','10001','01110'],'1':['00100','01100','00100','00100','00100','00100','01110'],'2':['01110','10001','00001','00010','00100','01000','11111'],'3':['11110','00001','00001','01110','00001','00001','11110'],'4':['00010','00110','01010','10010','11111','00010','00010'],'5':['11111','10000','10000','11110','00001','00001','11110'],'6':['01110','10000','10000','11110','10001','10001','01110'],'7':['11111','00001','00010','00100','01000','01000','01000'],'8':['01110','10001','10001','01110','10001','10001','01110'],'9':['01110','10001','10001','01111','00001','00001','01110'],
  ':':['00000','00100','00100','00000','00100','00100','00000'],'.':['00000','00000','00000','00000','00000','00100','00100'],'-':['00000','00000','00000','11111','00000','00000','00000'],'?':['01110','10001','00001','00010','00100','00000','00100'],'/':['00001','00001','00010','00100','01000','10000','10000'],'!':['00100','00100','00100','00100','00100','00000','00100'],
};
export function color(r,g,b){return ((r>>3)<<11)|((g>>2)<<5)|(b>>3);}
export const palette={background:color(8,15,29),mint:color(107,239,202),pink:color(242,157,197),white:color(237,243,250),muted:color(127,144,170),blue:color(64,152,243),yellow:color(249,207,99)};
export class Frame {
  constructor(){this.bytes=Buffer.alloc(FRAME_BYTES);this.rect(0,0,240,240,palette.background);}
  pixel(x,y,c){x=Math.round(x);y=Math.round(y);if(x<0||x>=240||y<0||y>=240)return;if((x-119.5)**2+(y-119.5)**2>119.5**2)return;this.bytes.writeUInt16LE(c,(y*240+x)*2);}
  rect(x,y,w,h,c){for(let j=Math.max(0,y);j<Math.min(240,y+h);j++)for(let i=Math.max(0,x);i<Math.min(240,x+w);i++)this.pixel(i,j,c);}
  line(x0,y0,x1,y1,c,width=1){const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0));for(let i=0;i<=n;i++)this.rect(Math.round(x0+(x1-x0)*i/(n||1))-Math.floor(width/2),Math.round(y0+(y1-y0)*i/(n||1))-Math.floor(width/2),width,width,c);}
  circle(cx,cy,r,c,fill=false){for(let y=-r;y<=r;y++)for(let x=-r;x<=r;x++){const d=x*x+y*y;if(d<=r*r&&(fill||d>=(r-2)*(r-2)))this.pixel(cx+x,cy+y,c);}}
  text(text,x,y,c=palette.white,scale=1){const clean=normalize(text).toUpperCase();for(const ch of clean){const rows=glyphs[ch]||glyphs['?'];for(let j=0;j<7;j++)for(let i=0;i<5;i++)if(rows[j][i]==='1')this.rect(x+i*scale,y+j*scale,scale,scale,c);x+=6*scale;}}
  center(text,y,c=palette.white,scale=1){const n=Math.min(text.length,Math.floor(210/(6*scale)));this.text(text.slice(0,n),Math.round((240-n*6*scale)/2),y,c,scale);}
  wrap(text,y,max=28,c=palette.white){let line='';for(const word of text.split(/\s+/)){if((line+' '+word).trim().length>max){this.center(line,y,c);y+=12;line=word;}else line=(line+' '+word).trim();if(y>200)break;}if(y<=200)this.center(line,y,c);return y+12;}
}
export function renderScreen(screen){
  if(screen.mode==='face')return null;
  const f=new Frame();
  if(screen.mode==='game'){
    const g=screen.game;f.center(g.kind==='velha'?'JOGO DA VELHA':g.kind==='vinte'?'20 PERGUNTAS':g.kind.toUpperCase(),27,palette.mint,2);
    if(g.kind==='velha'){
      for(let i=1;i<3;i++){f.line(51+i*46,56,51+i*46,194,palette.muted);f.line(51,56+i*46,189,56+i*46,palette.muted);}
      g.board.forEach((v,i)=>{const x=51+(i%3)*46,y=56+Math.floor(i/3)*46;if(v==='X'){f.line(x+12,y+12,x+34,y+34,palette.pink,3);f.line(x+34,y+12,x+12,y+34,palette.pink,3);}else if(v==='O')f.circle(x+23,y+23,14,palette.mint);else f.text(String(i+1),x+16,y+13,palette.muted,3);});
      f.center(g.done?(g.winner==='draw'?'EMPATE':g.winner==='X'?'VOCE VENCEU':'BOA PARTIDA'):'DIGA A CASA',207,palette.white);
    }else if(g.kind==='memoria'){
      g.cards.forEach((v,i)=>{const x=52+(i%3)*46,y=55+Math.floor(i/3)*35,matched=g.matched.includes(i);f.rect(x,y,40,29,matched?palette.mint:v===null?palette.blue:palette.pink);f.text(v===null?String(i+1):['SOL','LUA','FLOR','EST','PEIX','FOL'][v],x+5,y+10,palette.background,v===null?2:1);});f.center(`PARES ${g.score}/6`,206,palette.white);
    }else if(g.kind==='vinte'){f.center(g.done?`FIM EM ${g.round} RODADAS`:`PERGUNTA ${g.round+1} / 20`,58);f.wrap(g.prompt||'Pense em algo comum.',86,26);f.center(g.done?'CORRIGIR OU SAIR':'SIM / NAO / NAO SEI',205);
    }else if(g.kind==='quiz'){f.center(`PERGUNTA ${Math.min(5,g.round+1)} / 5`,55,palette.white);if(!g.done){let y=f.wrap(g.question,78,26);(g.options||[]).forEach((v,i)=>{y=f.wrap(`${i+1}: ${v}`,y+10,26,i===0?palette.mint:i===1?palette.pink:palette.yellow);});}else f.center(`ACERTOS ${g.score} / 5`,112,palette.pink,2);f.center(g.done?'FIM DO QUIZ':'DIGA 1, 2 OU 3',204);}
    else if(g.kind==='cores'){f.wrap(g.sequence.join(' - '),75,26);const cs={azul:palette.blue,verde:palette.mint,rosa:palette.pink,amarelo:palette.yellow};g.sequence.forEach((c,i)=>f.circle(48+(i%4)*47,120+Math.floor(i/4)*42,15,cs[c],true));f.center(g.done?'SEQUENCIA COMPLETA':'REPITA AS CORES',207);}
    else {f.circle(120,108,34,palette.yellow);f.line(94,108,146,108,palette.mint,2);f.center('SIGA A HISTORIA',166,palette.pink);f.center(g.done?'ESTRELA NO CEU':'DIGA SUA ESCOLHA',190);}
  }else if(screen.mode==='pet'){
    const p=screen.pet;f.center('VIDA DA AIA',35,palette.mint,2);f.circle(120,91,27,palette.pink);f.circle(110,86,3,palette.background,true);f.circle(130,86,3,palette.background,true);f.line(111,100,129,100,palette.white,2);
    f.text('ENERGIA VIRTUAL',55,139,palette.white);f.rect(55,153,130,8,palette.muted);f.rect(55,153,Math.round(p.energy*1.3),8,palette.mint);f.center(`ALEGRIA ${p.joy}`,176,palette.pink);f.center(`NIVEL ${p.level}`,199);
  }else if(screen.mode==='card'){f.center(screen.title||'AIA',36,palette.mint,2);f.wrap(screen.text||'',75,28);}
  else {f.center('AIA',80,palette.mint,3);f.center('PREPARANDO IMAGEM',137);}
  return f.bytes;
}
export class Display {
  constructor(store,dir){this.store=store;this.dir=join(dir,'media');mkdirSync(this.dir,{recursive:true,mode:0o700});this.screen={mode:'face',revision:0};this.frame=null;this.ack=null;}
  update(screen){let frame;if(screen.mode==='image'){if(!/^[a-f0-9-]{36}$/.test(screen.imageId))throw new Error('Identificador de imagem inválido.');frame=readFileSync(join(this.dir,screen.imageId+'.rgb565'));if(frame.length!==FRAME_BYTES)throw new Error('Imagem inválida.');}else frame=renderScreen(screen);this.screen=structuredClone(screen);this.frame=frame;}
  add(title,bytes){title=bounded(title,80,'Título');if(!Buffer.isBuffer(bytes)||bytes.length!==FRAME_BYTES)throw new Error('Use uma imagem 240×240 em RGB565.');
    const imageId=id(),file=join(this.dir,imageId+'.rgb565'),tmp=file+'.tmp';const clipped=Buffer.from(bytes);for(let y=0;y<240;y++)for(let x=0;x<240;x++)if((x-119.5)**2+(y-119.5)**2>119.5**2)clipped.writeUInt16LE(0,(y*240+x)*2);
    writeFileSync(tmp,clipped,{mode:0o600});renameSync(tmp,file);
    try{return this.store.update(s=>{if(s.media.length>=100)throw new Error('Limite de imagens atingido.');const item={id:imageId,title,createdAt:new Date().toISOString()};s.media.push(item);return item;});}catch(e){unlinkSync(file);throw e;}
  }
  remove(imageId){if(!/^[a-f0-9-]{36}$/.test(imageId))throw new Error('Imagem inválida.');this.store.update(s=>{s.media=s.media.filter(i=>i.id!==imageId);});try{unlinkSync(join(this.dir,imageId+'.rgb565'));}catch(e){if(e.code!=='ENOENT')throw e;}if(this.screen.imageId===imageId)this.update({mode:'face',revision:this.screen.revision+1});}
  acknowledged(revision){if(Number(revision)===this.screen.revision)this.ack={revision:this.screen.revision,at:new Date().toISOString()};}
}
