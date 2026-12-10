export const HEAD_CONVERSATION_PROTOCOL='continuous-v1';
export const HEAD_CAPTURE_BYTES=24000*2*31;
export const HEAD_CONVERSATION_INSTRUCTIONS='\nMODO ATUAL: conversa contínua na cabeça C3, já iniciada por Olá, AIA ou botão. Este modo substitui as instruções anteriores de ativação: após sua resposta, a cabeça mostra PODE FALAR e a pessoa continua sem chamar seu nome. Aguarde o fim da resposta para falar; esta cabeça ainda não escuta durante a reprodução. A fala termina após uma pausa, com limite de cerca de 30 segundos por frase. A sessão volta à chamada após 25 segundos sem começar uma fala, por botão ou pela frase pausar conversa. Não repita saudações nem a instrução de chamar a cada pergunta. Mantenha respostas breves e o assunto anterior. O rosto, o microfone e o alto-falante são da cabeça. Não alegue identificar a pessoa pela voz.';
export const HEAD_INTERRUPTION_INSTRUCTIONS=HEAD_CONVERSATION_INSTRUCTIONS.replace('Aguarde o fim da resposta para falar; esta cabeça ainda não escuta durante a reprodução.','A pessoa pode começar a falar durante sua resposta: a cabeça para a reprodução e escuta o novo pedido, sem botão ou nova chamada. Não presuma que ela ouviu a resposta interrompida completa.');
export function isPauseCommand(text) {
  // Accept a direct request, not quotations, negations or discussion of a command.
  if(/["“”«»]/.test(text)||/'[^']+'/.test(text))return false;
  const normalized=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z\s]/g,' ').trim().replace(/\s+/g,' ');
  return /^(?:(?:ola )?aia )?(?:por favor )?(?:(?:pode|voce pode|vamos|quero|quero que voce) )?(?:(?:pausar|pause|pausa|encerrar|encerre|encerra|parar|pare|para) (?:a |nossa |essa )?(?:conversa|sessao)|pausa na conversa|(?:pare|parar|para) de (?:me )?ouvir|(?:desligar|desligue|desliga) (?:o )?microfone)(?: (?:aia|por favor|agora))?(?: por favor)?$/.test(normalized);
}
