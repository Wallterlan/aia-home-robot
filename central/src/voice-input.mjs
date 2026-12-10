// Upload deadlines are independent of model/TTS processing deadlines.
export const DEFAULT_INPUT_TIMEOUT_MS = 15000;
export const VOICE_INPUT_TIMEOUT_MS = 65000;
export const PROGRESSIVE_UPLOAD_PROFILE = 'progressive-v1';

// The independent public server also routes small bodies to admin/music/
// printer readers. Its parser must allow long voice bodies, but those other
// readers keep their own15s receiving ceiling. Stop this timer when input is
// complete or an early response has finished; it is not a processing timeout.
export function guardRequestBodyDeadline(req, res, timeoutMs = DEFAULT_INPUT_TIMEOUT_MS) {
  if (req.complete) return () => {};
  let timer;
  const clean = () => {
    clearTimeout(timer);
    req.off('end', clean); req.off('close', clean); req.off('error', clean);
    res.off('finish', clean); res.off('close', clean);
  };
  timer = setTimeout(() => {
    clean();
    if (!req.complete && !req.destroyed) req.destroy();
  }, timeoutMs);
  timer.unref?.();
  req.once('end', clean); req.once('close', clean); req.once('error', clean);
  res.once('finish', clean); res.once('close', clean);
  return clean;
}

export async function readRequestBody(req, max, {
  signal, timeoutMs = DEFAULT_INPUT_TIMEOUT_MS,
} = {}) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(max) || max < 1 || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error('Limite de entrada inválido.');
  let size = 0;
  const parts = [];
  const abort = () => req.destroy(new Error('Recepção de entrada cancelada.'));
  const timer = setTimeout(() => req.destroy(new Error('Tempo de recepção da entrada esgotado.')), timeoutMs);
  timer.unref?.();
  signal?.addEventListener('abort', abort, {once: true});
  try {
    // Destroying the incomplete request wakes this iterator immediately. A
    // cancelled or timed-out prefix must never be treated as a complete turn.
    for await (const part of req) {
      signal?.throwIfAborted();
      size += part.length;
      if (size > max) throw new Error('Entrada excede o limite permitido.');
      parts.push(part);
    }
    signal?.throwIfAborted();
    return Buffer.concat(parts, size);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
