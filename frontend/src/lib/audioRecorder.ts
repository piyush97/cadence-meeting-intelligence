/**
 * Pure TypeScript Web Audio / MediaRecorder capture with 16 kHz mono WAV encoding.
 * Producing standard WAV avoids requiring external `ffmpeg` on macOS/Windows desktop installs.
 */

export const MAX_WAV_BYTES = 20 * 1024 * 1024;
export const SILENCE_PEAK_THRESHOLD = 0.0015;
const TARGET_SAMPLE_RATE = 16000;

export function dedupeAudioInputDevices(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  const seen = new Set<string>();
  const out: MediaDeviceInfo[] = [];
  for (const d of devices) {
    if (d.kind !== 'audioinput') continue;
    const id = d.deviceId?.trim() || '';
    if (!id || id === 'default' || id === 'communications') continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(d);
  }
  return out;
}

export function resolveAudioDeviceLabel(
  track: MediaStreamTrack | undefined,
  devices: MediaDeviceInfo[],
): string {
  if (!track) return 'System default microphone';
  const rawLabel = track.label?.trim() || '';
  if (rawLabel && !/^(default|communications)$/i.test(rawLabel)) {
    return rawLabel;
  }
  const groupId = typeof track.getSettings === 'function' ? track.getSettings().groupId : undefined;
  if (groupId) {
    const matched = devices.find(
      (d) =>
        d.kind === 'audioinput' &&
        d.groupId === groupId &&
        d.deviceId !== 'default' &&
        d.deviceId !== 'communications' &&
        Boolean(d.deviceId?.trim()) &&
        Boolean(d.label?.trim()),
    );
    if (matched?.label) {
      return `Default (${matched.label.trim()})`;
    }
  }
  return 'System default microphone';
}

const PREFERRED_MIC_STORAGE_KEY = 'cadence.preferredMicDeviceId';

/** Microphone chosen in the Record dialog, shared with the pill and launcher windows. */
export function loadPreferredMicId(): string {
  try {
    return localStorage.getItem(PREFERRED_MIC_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function savePreferredMicId(deviceId: string): void {
  try {
    if (deviceId) localStorage.setItem(PREFERRED_MIC_STORAGE_KEY, deviceId);
    else localStorage.removeItem(PREFERRED_MIC_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode); fall back to the system default.
  }
}

export async function requestMicrophoneStream(selectedDeviceId: string): Promise<MediaStream> {
  const baseAudio: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: true,
  };
  const trimmed = selectedDeviceId.trim();

  if (trimmed && trimmed !== 'default') {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...baseAudio, deviceId: { exact: trimmed } },
        video: false,
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') {
        throw err;
      }
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...baseAudio, deviceId: { ideal: trimmed } },
          video: false,
        });
      } catch (err2) {
        const name2 = err2 instanceof DOMException ? err2.name : '';
        if (name2 !== 'OverconstrainedError' && name2 !== 'TypeError') {
          throw err2;
        }
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
    }
  }

  try {
    return await navigator.mediaDevices.getUserMedia({ audio: baseAudio, video: false });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name !== 'OverconstrainedError' && name !== 'TypeError') {
      throw err;
    }
    return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  }
}

export function computeMeterLevels(
  analyser: AnalyserNode,
  timeBuf: Float32Array<ArrayBuffer>,
  freqBuf: Uint8Array<ArrayBuffer>,
  barCount = 16,
): { levels: number[]; rms: number; peak: number } {
  if (typeof analyser.getFloatTimeDomainData === 'function') {
    analyser.getFloatTimeDomainData(timeBuf);
  } else {
    const byteTime = new Uint8Array(new ArrayBuffer(timeBuf.length));
    analyser.getByteTimeDomainData(byteTime);
    for (let i = 0; i < timeBuf.length; i += 1) {
      timeBuf[i] = (byteTime[i] - 128) / 128;
    }
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < timeBuf.length; i += 1) {
    const sample = timeBuf[i];
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, timeBuf.length));
  const db = 20 * Math.log10(Math.max(rms, 1e-6));
  const rmsNorm = Math.max(0, Math.min(1, (db + 58) / 50));

  analyser.getByteFrequencyData(freqBuf);

  const levels = new Array<number>(barCount);
  if (peak < SILENCE_PEAK_THRESHOLD) {
    levels.fill(0.08);
    return { levels, rms, peak };
  }

  const sampleRate = analyser.context?.sampleRate || 48000;
  const binHz = sampleRate / Math.max(1, analyser.fftSize);
  const minFreq = 85;
  const maxFreq = 4200;
  const freqRatio = maxFreq / minFreq;

  for (let i = 0; i < barCount; i += 1) {
    const t = barCount > 1 ? i / (barCount - 1) : 0.5;
    const targetHz = minFreq * Math.pow(freqRatio, t);
    const binIdx = Math.max(
      0,
      Math.min(freqBuf.length - 1, Math.round(targetHz / Math.max(1e-6, binHz))),
    );
    const freqVal = freqBuf[binIdx] / 255;
    const centerWeight = rmsNorm > 0.02 ? 1 - Math.abs(t - 0.5) * 0.45 : 0;
    const energy = freqVal * 0.55 + rmsNorm * (0.45 + centerWeight * 0.25);
    levels[i] = Math.max(0.08, Math.min(1, energy));
  }

  return { levels, rms, peak };
}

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

function measureBufferPeak(buffer: AudioBuffer): number {
  let maxPeak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i += 1) {
      const abs = Math.abs(data[i]);
      if (abs > maxPeak) maxPeak = abs;
    }
  }
  return maxPeak;
}

export async function finalizeRecording(
  chunks: Blob[],
  mimeType: string,
  fallbackDurationSec: number,
): Promise<{
  file: File;
  durationSec: number;
  isWav: boolean;
  peakAmplitude: number | null;
  isSilent: boolean;
}> {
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
        const peakAmplitude = measureBufferPeak(decoded);
        const isSilent = peakAmplitude < SILENCE_PEAK_THRESHOLD;
        const wavBlob = await encodeAudioBufferToWav16kMono(decoded);
        if (wavBlob.size <= MAX_WAV_BYTES) {
          return {
            file: new File([wavBlob], `cadence-recording-${stamp}.wav`, { type: 'audio/wav' }),
            durationSec,
            isWav: true,
            peakAmplitude,
            isSilent,
          };
        }
        const ext = extensionForMimeType(effectiveMime);
        return {
          file: new File([rawBlob], `cadence-recording-${stamp}${ext}`, { type: effectiveMime }),
          durationSec,
          isWav: false,
          peakAmplitude,
          isSilent,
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
    peakAmplitude: null,
    isSilent: false,
  };
}
