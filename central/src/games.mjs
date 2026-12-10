import {startTwenty,nextTwenty,answerTwenty,catalog,traits} from './twenty-questions.mjs';
import { randomInt } from 'node:crypto';
import { normalize } from './state.mjs';

const numbers = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12 };
export function spokenNumbers(text) {
  return normalize(text).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).flatMap(v => /^\d+$/.test(v) ? [Number(v)] : numbers[v] ? [numbers[v]] : []);
}
const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
export const winner = board => { for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a]; return board.every(Boolean) ? 'draw' : null; };
function minimax(board, ai) {
  const done = winner(board); if (done) return done === 'O' ? 10 : done === 'X' ? -10 : 0;
  const scores = [];
  for (let i=0;i<9;i++) if (!board[i]) { board[i] = ai ? 'O' : 'X'; scores.push(minimax(board, !ai)); board[i] = ''; }
  return ai ? Math.max(...scores) : Math.min(...scores);
}
const quiz = [
  { q: 'Qual planeta é conhecido como planeta vermelho?', options: ['Marte', 'Vênus', 'Júpiter'], answer: 1 },
  { q: 'Quantos lados tem um triângulo?', options: ['Dois', 'Três', 'Quatro'], answer: 2 },
  { q: 'Qual destes animais é um mamífero?', options: ['Tubarão', 'Sardinha', 'Golfinho'], answer: 3 },
  { q: 'Qual é o maior oceano da Terra?', options: ['Pacífico', 'Atlântico', 'Índico'], answer: 1 },
  { q: 'Qual instrumento mede a temperatura?', options: ['Régua', 'Termômetro', 'Bússola'], answer: 2 },
];
const colors = ['azul', 'verde', 'rosa', 'amarelo'];
const adventure = {
  inicio: { text: 'Uma estrela caiu no jardim. Você vai pelo caminho um, a ponte, ou dois, a trilha das flores?', choices: {1:'ponte',2:'flores'} },
  ponte: { text: 'Um pássaro pede ajuda para levar uma folha. Um: ajudar. Dois: perguntar onde está a estrela.', choices: {1:'ninho',2:'estrela'} },
  flores: { text: 'Uma flor luminosa mostra duas pistas. Um: seguir o brilho. Dois: ouvir a canção.', choices: {1:'estrela',2:'ninho'} },
  ninho: { text: 'No ninho há um mapa da estrela. Você ajudou um amigo e encontrou o caminho! Diga um para seguir.', choices: {1:'estrela'} },
  estrela: { text: 'Você encontrou a estrela e a devolveu ao céu. A aventura terminou com o jardim iluminado!', choices: {} },
};

export class Games {
  constructor() { this.state = null; this.last = '';this.history=[]; }
  start(kind) {
    if (!['velha','memoria','quiz','aventura','cores','vinte'].includes(kind)) throw new Error('Escolha velha, memória, quiz, aventura, cores ou vinte perguntas.');
    const s = { kind, done: false, round: 0, score: 0 };
    if (kind === 'vinte') Object.assign(s,startTwenty());
    if (kind === 'velha') s.board = Array(9).fill('');
    if (kind === 'memoria') { s.cards = [0,0,1,1,2,2,3,3,4,4,5,5]; for (let i=11;i>0;i--) { const j=randomInt(i+1); [s.cards[i],s.cards[j]]=[s.cards[j],s.cards[i]]; } s.matched=[]; s.open=[]; }
    if (kind === 'aventura') s.node = 'inicio';
    if (kind === 'cores') s.sequence = [colors[randomInt(colors.length)]];
    this.state = s;this.history=[];
    return this.result((kind==='vinte'?'Pense em um item do meu catálogo de 27 animais e objetos. Diga catálogo para ouvir as opções. Responda sim, não ou não sei. ':'')+this.prompt());
  }
  result(text) { this.last = text; return { text, mode: 'game', game: this.view(), followup: !!this.state && !this.state.done }; }
  view() {
    if (!this.state) return null;
    const s = structuredClone(this.state);
    if(s.kind==='vinte'){delete s.candidates;delete s.asked;s.prompt=s.done?this.last:s.guess!==null?`Meu palpite: ${catalog[s.guess].name}. Acertei?`:traits.find(t=>t[0]===s.question)?.[1]||'Pense em um item do catálogo.';s.catalogSize=27;}
    if (s.kind === 'quiz'&&!s.done){s.question=quiz[s.round].q;s.options=quiz[s.round].options;}
    if (s.kind === 'memoria') s.cards = s.cards.map((c,i) => s.open.includes(i) || s.matched.includes(i) ? c : null);
    return s;
  }
  stop() { this.state=null;this.history=[]; this.last=''; return { text:'Saí do jogo. Podemos conversar.', mode:'face', followup:false }; }
  prompt() {
    const s=this.state; if (!s) return '';
    if (s.kind==='vinte') return s.done?this.last:nextTwenty(s);
    if (s.kind==='velha') return 'Você é o X. Diga uma casa livre de um a nove, como está na tela. Pode dizer repetir ou sair.';
    if (s.kind==='memoria') return 'Encontre os pares. Diga os números de duas cartas, de um a doze. Pode dizer sair.';
    if (s.kind==='quiz') { const q=quiz[s.round]; return q.q+' '+q.options.map((o,i)=>`${i+1}: ${o}.`).join(' '); }
    if (s.kind==='aventura') return adventure[s.node].text;
    return 'Repita as cores nesta ordem: '+s.sequence.join(', ')+'.';
  }
  handle(text) {
    if (!this.state) return null;
    const n=normalize(text).replace(/[.!?]+$/,'');
    if (/\b(sair|parar|cancelar|voltar ao rosto|encerrar)\b/.test(n)) return this.stop();
    if (/\b(corrigir|corrige|desfazer|desfaca|voltar jogada)\b/.test(n)){if(!this.history.length)return this.result('Não há uma jogada anterior para corrigir. '+this.prompt());this.state=this.history.pop();return this.result('Desfiz a última jogada. '+this.prompt());}
    if (/\b(repetir|repete|ajuda|como jogar)\b/.test(n)) return this.result(this.state.done ? this.last : this.prompt());
    if(this.state.kind==='vinte'&&n==='catalogo')return this.result('As opções são: '+catalog.map(x=>x.name).join(', ')+'. '+this.prompt());
    if (this.state.done) return this.result('A partida terminou. Diga sair ou peça uma nova partida depois.');
    const s=this.state, nums=spokenNumbers(text);
    if(s.kind==='vinte'){const before=structuredClone(s),r=answerTwenty(s,text);if(r.valid)this.history.push(before);return this.result(r.text);}
    if (s.kind==='velha') {
      let move=nums.length===1?nums[0]-1:-1;
      if (/linha/.test(n)&&/coluna/.test(n)&&nums.length===2&&nums.every(x=>x>=1&&x<=3)) move=(nums[0]-1)*3+nums[1]-1;
      if (move<0||move>8||s.board[move]) return this.result('Essa casa não está disponível ou não entendi. Diga o número de uma casa livre.');
      this.history.push(structuredClone(s));s.board[move]='X'; s.round++;
      let done=winner(s.board), ai=-1;
      if (!done) { let best=-Infinity; for (const i of [4,0,2,6,8,1,3,5,7]) if (!s.board[i]) { s.board[i]='O'; const score=minimax(s.board,false); s.board[i]=''; if(score>best){best=score;ai=i;} } s.board[ai]='O'; done=winner(s.board); }
      s.done=!!done; s.winner=done;
      return this.result(done==='draw'?'Deu empate! Boa partida.':done==='X'?'Você venceu! Boa jogada.':done==='O'?'Completei uma linha. Obrigada pela partida!':`Coloquei meu O na casa ${ai+1}. Qual é a sua próxima casa?`);
    }
    if (s.kind==='memoria') {
      if (nums.length<1||nums.length>2||nums.some(v=>v<1||v>12)) return this.result('Diga uma ou duas cartas de um a doze.');
      if (s.open.length===2) s.open=[];
      const selected=[...s.open,...nums.map(x=>x-1)];
      if(selected.length>2||new Set(selected).size!==selected.length||selected.some(i=>s.matched.includes(i)))return this.result('Escolha cartas diferentes que ainda não formaram um par.');
      this.history.push(structuredClone(s));s.open=selected;
      const names=['sol','lua','flor','estrela','peixe','folha'];
      const reveal=selected.map(i=>`Carta ${i+1}: ${names[s.cards[i]]}.`).join(' ');
      if(selected.length===1)return this.result(reveal+' Diga a segunda carta.');
      s.round++;
      if(s.cards[selected[0]]===s.cards[selected[1]]) {s.matched.push(...selected);s.score++;s.done=s.matched.length===12;return this.result(reveal+(s.done?' Você encontrou todos os pares!':' Formou um par! Escolha mais duas cartas.'));}
      return this.result(reveal+' São diferentes. Escolha as próximas duas cartas.');
    }
    if(s.kind==='quiz') {
      const q=quiz[s.round]; const answer=nums.length===1?nums[0]:q.options.findIndex(o=>normalize(o)===n)+1;
      if(answer<1||answer>3)return this.result('Diga um, dois ou três. '+this.prompt());
      this.history.push(structuredClone(s));const correct=answer===q.answer;if(correct)s.score++;s.round++;s.done=s.round===quiz.length;
      const feedback=correct?'Acertou! ':'A resposta é '+q.options[q.answer-1]+'. ';
      return this.result(feedback+(s.done?`Terminamos: ${s.score} de ${quiz.length}. Obrigada por brincar!`:this.prompt()));
    }
    if(s.kind==='aventura') {
      const target=nums.length===1?adventure[s.node].choices[nums[0]]:null;
      if(!target)return this.result('Diga o número de uma das opções. '+this.prompt());
      this.history.push(structuredClone(s));s.node=target;s.round++;s.done=Object.keys(adventure[target].choices).length===0;return this.result(this.prompt());
    }
    const said=n.split(/[ ,;.]+/).filter(v=>colors.includes(v));
    if(!said.length)return this.result('Diga as cores. '+this.prompt());
    if(said.length!==s.sequence.length||said.some((v,i)=>v!==s.sequence[i]))return this.result('Vamos tentar a mesma sequência. '+this.prompt());
    this.history.push(structuredClone(s));s.score++;s.round++;s.done=s.round>=6;if(!s.done)s.sequence.push(colors[randomInt(colors.length)]);
    return this.result(s.done?'Você completou seis sequências! Muito bem.':'Isso! '+this.prompt());
  }
}
