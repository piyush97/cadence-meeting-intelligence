/**
 * Pure TypeScript Web Audio / MediaRecorder capture with 16 kHz mono WAV encoding.
 * Producing standard WAV avoids requiring external `ffmpeg` on macOS/Windows desktop installs.
 */

export const MAX_WAV_BYTES = 20 * 1024 * 1024;
const TARGET_SAMPLE_RATE = 16000;

export function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function extensionForMimeType(mimeType: string): string {
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  switch (clean) {
    case 'audio/wav':
    case 'audio/x-wav':
      return '.wav';
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/aac':
      return '.m4a';
    case 'audio/ogg':
      return '.ogg';
    case 'audio/mpeg':
      return '.mp3';
    default:
      return '.webm';
  }
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function mixToMonoSamples(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const channels = buffer.numberOfChannels;
  const out = new Float32Array(length);
  if (channels === 0) return out;
  for (let ch = 0; ch < channels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      out[i] += data[i] / channels;
    }
  }
  return out;
}

function encodePcm16MonoWav(samples: Float32Array, sampleRate: number): Blob {
  const dataLength = samples.length * 2;
  const arrayBuf = new ArrayBuffer(44 + dataLength);
  const view = new DataView(arrayBuf);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([arrayBuf], { type: 'audio/wav' });
}

export async function encodeAudioBufferToWav16kMono(buffer: AudioBuffer): Promise<Blob> {
  if (typeof OfflineAudioContext !== 'undefined' && buffer.sampleRate !== TARGET_SAMPLE_RATE) {
    const targetLength = Math.max(1, Math.ceil(buffer.duration * TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return encodePcm16MonoWav(rendered.getChannelData(0), TARGET_SAMPLE_RATE);
  }
  return encodePcm16MonoWav(mixToMonoSamples(buffer), buffer.sampleRate);
}

export async function finalizeRecording(
  chunks: Blob[],
  mimeType: string,
  fallbackDurationSec: number,
): Promise<{ file: File; durationSec: number; isWav: boolean }> {
  const effectiveMime = mimeType || chunks[0]?.type || 'audio/webm';
  const rawBlob = new Blob(chunks, { type: effectiveMime });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      try {
        const buf = await rawBlob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        const durationSec = Math.max(1, Math.round(decoded.duration || fallbackDurationSec));
        const wavBlob = await encodeAudioBufferToWav16kMono(decoded);
        if (wavBlob.size <= MAX_WAV_BYTES) {
          return {
            file: new File([wavBlob], `cadence-recording-${stamp}.wav`, { type: 'audio/wav' }),
            durationSec,
            isWav: true,
          };
        }
        const ext = extensionForMimeType(effectiveMime);
        return {
          file: new File([rawBlob], `cadence-recording-${stamp}${ext}`, { type: effectiveMime }),
          durationSec,
          isWav: false,
        };
      } finally {
        await ctx.close().catch(() => undefined);
      }
    }
  } catch {
    // Fall back to raw MediaRecorder blob if decodeAudioData is unsupported for this codec
  }

  const ext = extensionForMimeType(effectiveMime);
  return {
    file: new File([rawBlob], `cadence-recording-${stamp}${ext}`, { type: effectiveMime }),
    durationSec: Math.max(1, Math.round(fallbackDurationSec)),
    isWav: false,
  };
}
