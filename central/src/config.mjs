import { resolve } from 'node:path';
export function readConfig(env = process.env) {
  const config = {
    provider: env.C3_PROVIDER || 'mock', host: env.C3_HOST || '127.0.0.1',
    port: Number(env.C3_PORT || 8787), token: env.C3_DEVICE_TOKEN || '',
    timezone: env.C3_TIMEZONE || 'America/Fortaleza',
    dataDir: resolve(env.C3_DATA_DIR || 'data'),
    publicHealthMinimal: env.C3_PUBLIC_HEALTH_MINIMAL === '1',
    openaiKey: env.OPENAI_API_KEY || '', anthropicKey: env.ANTHROPIC_API_KEY || '',
    textModel: env.OPENAI_TEXT_MODEL || 'gpt-5.4-mini',
    claudeModel: env.ANTHROPIC_TEXT_MODEL || 'claude-haiku-4-5-20251001',
    transcribeModel: env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe',
    voiceModel: env.OPENAI_VOICE_MODEL || 'gpt-realtime-2.1-mini',
    voice: env.OPENAI_VOICE || 'marin',
  };
  if (!['mock', 'openai', 'anthropic'].includes(config.provider)) throw new Error('Provedor inválido.');
  if (config.token.length < 24 || config.token.startsWith('SUBSTITUA')) throw new Error('Execute npm run configurar para criar o acesso local.');
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Porta inválida.');
  new Intl.DateTimeFormat('pt-BR', { timeZone: config.timezone }).format();
  if (config.provider === 'openai' && !config.openaiKey) throw new Error('OPENAI_API_KEY não configurada.');
  if (config.provider === 'anthropic' && !config.anthropicKey) throw new Error('ANTHROPIC_API_KEY não configurada.');
  return config;
}
