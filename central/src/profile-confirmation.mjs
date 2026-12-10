import {normalize} from './state.mjs';
import {profileConfirmationInput} from './runtime.mjs';

// This is an output consistency guard, not an identity detector. Only a new
// human turn handled by Companion may confirm the proposal it creates.
function requestContext(text) {
  const n=normalize(text).replace(/^(?:aia[, ]+|por favor[, ]+)/,'').trim();
  if(/["“”‘’«»`\n]/u.test(n)||/\b(?:exemplo|frase|citacao|citou|traduz|explique|significa|pergunta|perguntar)\b/.test(n))return null;
  const selection=n.match(/^(?:use|usar|selecione|selecionar|quero usar|pode usar|troque para) (?:o )?perfil (?:de |do |da )?([\p{L}\p{M} .'-]+?)[.!?]*$/u);
  if(selection)return {kind:'selection',name:selection[1].trim()};
  const email=/\b(?:e-?mails?|gmail|outlook)\b/.test(n);
  const command=/^(?:quais? (?:sao |e )?(?:(?:os|as) )?(?:meus|minhas)|leia\b|ler\b|liste\b|listar\b|mostre\b|mostrar\b|consulte\b|consultar\b|quero (?:ler|ver|consultar)\b|pode (?:ler|listar|mostrar|consultar)\b|meus e-?mails? (?:estao|foram)\b|o que (?:diz|tem|chegou)\b)/.test(n);
  if(!email||!command)return null;
  const action=/\b(?:conectados?|configurados?|conexao)\b/.test(n)?'status':/^(?:leia|ler|pode ler|quero ler|o que diz)\b/.test(n)?'read':/\bnao lid[oa]s?\b/.test(n)?'unread':'list';
  const reference=n.match(/\b(mais recente|ultimo|ultima|primeiro|primeira|segundo|segunda|terceiro|terceira|quarto|quarta|quinto|quinta|proximo|proxima)\b/);
  const item=action==='read'?(reference?.[1]||null):null;
  return {kind:'email',action,item,query:/\bgmail\b/.test(n)&&!/\boutlook\b/.test(n)?'gmail':/\boutlook\b/.test(n)&&!/\bgmail\b/.test(n)?'outlook':'all'};
}

export function directSelectionQuestion(text) {
  if(typeof text!=='string'||text.length>400||/["“”‘’«»`\n:]/u.test(text))return false;
  const n=normalize(text),sentences=n.split(/(?<=[.!?])\s+/),question=sentences.pop();
  const target='(?:(?:esse|este|seu|o seu|o) perfil|(?:o )?perfil(?: (?:de |do |da )?[\\p{L}\\p{M} .\'-]+)?)';
  if(!new RegExp('^(?:posso|podemos) (?:usar|selecionar|ativar|acessar|utilizar) '+target+'(?: para (?:ler|consultar|acessar|ver) (?:os |seus |meus )?e-?mails?)?\\?$','u').test(question))return false;
  return sentences.every(s=>/^voce e [\p{L}\p{M} .'-]+\?$/u.test(s)||/^(?:seu e-?mail ja esta conectado ao perfil|encontrei (?:o |seu |um )?perfil|ja existe (?:o |um )?perfil) [\p{L}\p{M} .'-]+[.!]$/u.test(s));
}

export function pendingKind(pending) {
  return !pending?'none':['profile','memory','rename','forget_profile','routine','external'].includes(pending.kind)?pending.kind:'other';
}

export function preservePendingForProfileTool(companion,input,name,args) {
  if(!companion.pending||companion.pending.kind==='profile'||requestContext(input)?.kind!=='email')return null;
  const wouldReplace=name==='family_profile'&&['introduce','select'].includes(args?.action)||name==='integration'&&args?.service==='email'&&!companion.profile();
  return wouldReplace?{ok:true,pending:true,question:companion.pending.question,followup:true}:null;
}

export function guardProfileConfirmation({companion,input,answer,mailContentReturned=false,toolProfileProposal=false,protectedPending=null}) {
  const restore=pending=>{
    if(pending.expiresAt<+companion.clock()){
      companion.pending=null;
      return {answer:'A confirmação anterior expirou. Faça o pedido novamente.',handled:true};
    }
    return {answer:pending.question,handled:true};
  };
  if(protectedPending&&companion.pending===protectedPending)return restore(protectedPending);
  // Never reinterpret a mailbox result or quoted/read material as an identity
  // request, even if it happens to contain the canonical confirmation phrase.
  if(mailContentReturned)return {answer,handled:false};
  const pending=companion.pending;
  const context=requestContext(input);
  if(toolProfileProposal&&pending?.kind==='profile'){
    if(context?.kind==='email')companion.attachEmailProfileRequest(context);
    const restored=restore(pending);
    return {...restored,handled:companion.pending!==pending};
  }
  const active=companion.profile();
  if(!context&&active&&!pending&&directSelectionQuestion(answer)&&profileConfirmationInput(input,{kind:'profile',data:{existingId:active.id}},name=>companion.namedProfile(name))==='yes')return {answer:'Seu perfil já está ativo. Não precisa confirmar novamente; pode fazer o próximo pedido.',handled:true};
  if(!context||!directSelectionQuestion(answer))return {answer,handled:false};
  if(pending)return restore(pending);
  let proposal;
  try {
    if(context.kind==='email'){
      if(active)return {answer:'Seu perfil já está ativo; não precisa confirmar novamente. Pode repetir o pedido que deseja consultar.',handled:true};
      proposal=companion.stageEmailProfile(context);
    }else if(companion.namedProfile(context.name)){
      proposal=companion.stageProfile(context.name,'unspecified',{existingOnly:true});
      if(proposal.alreadyActive)return {answer:proposal.text,handled:true};
    }
  }catch{/* Ambiguous/unknown names must not become a new profile. */}
  return {answer:proposal?.question||'Qual é o nome do seu perfil já cadastrado? Não é preciso criar outro perfil.',handled:true};
}
