import {normalize} from './state.mjs';
// A small explicit catalog makes the game deterministic and honest about scope.
export const traits=[['animal','É um animal?'],['domestico','Costuma viver com pessoas como animal doméstico?'],['voa','Consegue voar?'],['agua','Vive principalmente na água?'],['penas','Tem penas?'],['pelos','Tem pelos?'],['rodas','Tem rodas?'],['motor','Usa motor?'],['eletrico','Precisa de eletricidade para a função principal?'],['comida','É um alimento?'],['fruta','É uma fruta?'],['tela','Tem uma tela?'],['cozinha','É usado para cozinhar?'],['musica','É um instrumento musical?'],['grande','Normalmente é maior que uma pessoa?'],['escrever','Serve para escrever no papel?'],['sentar','Serve para sentar?'],['vestir','É algo que se veste?'],['chuva','É usado para se proteger da chuva?'],['tempo','Serve para ver as horas?']];
export const catalog=[['gato','animal domestico pelos'],['cachorro','animal domestico pelos'],['papagaio','animal domestico voa penas'],['peixe','animal agua'],['golfinho','animal agua grande'],['elefante','animal grande'],['borboleta','animal voa'],['pato','animal agua penas voa'],['bicicleta','rodas'],['carro','rodas motor grande'],['avião','motor grande voa'],['barco','motor agua grande'],['celular','eletrico tela'],['televisão','eletrico tela grande'],['geladeira','eletrico grande'],['panela','cozinha'],['fogão','cozinha grande'],['maçã','comida fruta'],['banana','comida fruta'],['pão','comida'],['violão','musica'],['piano','musica grande'],['lápis','escrever'],['cadeira','sentar'],['camisa','vestir'],['guarda-chuva','chuva'],['relógio','tempo']].map(([name,list],id)=>({id,name,traits:list.split(' ')}));
export function startTwenty(){return {candidates:catalog.map(x=>x.id),asked:[],question:null,guess:null,round:0,done:false};}
export function nextTwenty(s){
 if(s.round>=20||!s.candidates.length){s.done=true;return 'Cheguei ao limite ou não encontrei uma opção no meu catálogo. Diga corrigir ou sair.';}
 if(s.candidates.length===1){s.guess=s.candidates[0];s.question=null;return `Meu palpite é ${catalog[s.guess].name}. Acertei?`;}
 const available=traits.map(([id,text])=>({id,text,yes:s.candidates.filter(i=>catalog[i].traits.includes(id)).length})).filter(t=>!s.asked.includes(t.id)&&t.yes>0&&t.yes<s.candidates.length).sort((a,b)=>Math.abs(s.candidates.length/2-a.yes)-Math.abs(s.candidates.length/2-b.yes));
 if(!available.length){s.guess=s.candidates[0];s.question=null;return `Meu palpite é ${catalog[s.guess].name}. Acertei?`;}
 s.guess=null;s.question=available[0].id;return `Pergunta ${s.round+1} de até 20: ${available[0].text}`;
}
export function answerTwenty(s,text){
 const n=normalize(text).replace(/[.!?]+$/,'');const answer=/^(sim|isso|acertou|correto)$/.test(n)?true:/^(nao|errou|incorreto)$/.test(n)?false:/^(nao sei|talvez|pular|pule)$/.test(n)?null:undefined;
 if(answer===undefined)return {valid:false,text:'Responda sim, não ou não sei. Pode dizer repetir, corrigir ou sair.'};
 if(s.guess!==null){s.round++;if(answer===true){s.done=true;return {valid:true,text:`Acertei: ${catalog[s.guess].name}! Obrigada por brincar.`};}s.candidates=s.candidates.filter(i=>i!==s.guess);}
 else {s.round++;s.asked.push(s.question);if(answer!==null)s.candidates=s.candidates.filter(i=>catalog[i].traits.includes(s.question)===answer);}
 return {valid:true,text:nextTwenty(s)};
}
