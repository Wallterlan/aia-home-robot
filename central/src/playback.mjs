import { SAMPLE_RATE, MAX_OUTPUT_BYTES } from './audio.mjs';

// Offline speech gain with a predictive limiter. The original PCM is unchanged.
export function prepareSpeakerPCM(pcm) {
  if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || pcm.length > MAX_OUTPUT_BYTES) {
    throw new Error('Áudio de reprodução inválido.');
  }
  const count = pcm.length / 2;
  const window = SAMPLE_RATE / 50; // 20 ms; exclude pauses from gain estimation.
  let activeEnergy = 0, activeCount = 0;
  for (let start = 0; start < count; start += window) {
    const end = Math.min(count, start + window);
    let energy = 0;
    for (let i = start; i < end; i++) energy += pcm.readInt16LE(i * 2) ** 2;
    if (Math.sqrt(energy / (end - start)) >= 350) {
      activeEnergy += energy;
      activeCount += end - start;
    }
  }
  const rms = activeCount ? Math.sqrt(activeEnergy / activeCount) : 0;
  const boost = rms ? Math.min(6, Math.max(1, 12000 / rms)) : 1;
  const ceiling = 30000;
  const gains = new Float32Array(count);
  const attack = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.005));
  const release = 1 - Math.exp(-1 / (SAMPLE_RATE * 0.050));
  let next = boost;
  // Work backwards to reduce gain smoothly before peaks, without delaying speech.
  for (let i = count - 1; i >= 0; i--) {
    const peak = Math.abs(pcm.readInt16LE(i * 2));
    const limit = peak ? Math.min(boost, ceiling / peak) : boost;
    next = Math.min(limit, next + (boost - next) * attack);
    gains[i] = next;
  }
  const output = Buffer.alloc(pcm.length);
  let gain = gains[0];
  for (let i = 0; i < count; i++) {
    gain = Math.min(gains[i], gain + (boost - gain) * release);
    const sample = Math.round(pcm.readInt16LE(i * 2) * gain);
    output.writeInt16LE(Math.max(-ceiling, Math.min(ceiling, sample)), i * 2);
  }
  return output;
}
