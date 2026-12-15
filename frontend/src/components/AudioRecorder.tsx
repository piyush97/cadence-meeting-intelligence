import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Square,
} from 'lucide-react';
import {
  finalizeRecording,
  pickSupportedAudioMimeType,
} from '../lib/audioRecorder';

interface AudioRecorderProps {
  active: boolean;
  transcriptionProvider: string | null;
  onFileReady: (file: File | null, durationSec?: number) => void;
  onRecordingStateChange?: (recording: boolean) => void;
  onOpenProviderSettings: () => void;
}

type RecorderPhase = 'idle' | 'recording' | 'paused' | 'processing' | 'ready';

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function AudioRecorder({
  active,
  transcriptionProvider,
  onFileReady,
  onRecordingStateChange,
  onOpenProviderSettings,
}: AudioRecorderProps) {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [levels, setLevels] = useState<number[]>(() => new Array(16).fill(0.08));
  const [recordedFile, setRecordedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isWav, setIsWav] = useState(true);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const mimeRef = useRef('');

  const stopMeterAndTracks = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setLevels(new Array(16).fill(0.08));
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const mics = list.filter((d) => d.kind === 'audioinput');
      setDevices(mics);
    } catch {
      // Ignore enumerate failures before permission
    }
  }, []);

  useEffect(() => {
    if (active) {
      void refreshDevices();
    } else {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors on close
        }
      }
      stopMeterAndTracks();
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setRecordedFile(null);
      setElapsedSec(0);
      elapsedRef.current = 0;
      setPhase('idle');
      setError(null);
      onFileReady(null);
      onRecordingStateChange?.(false);
    }
  }, [active, refreshDevices, stopMeterAndTracks, onFileReady, onRecordingStateChange]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      stopMeterAndTracks();
    };
  }, [stopMeterAndTracks]);

  const startAnalyser = (stream: MediaStream) => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    audioCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    source.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteFrequencyData(data);
      const next = new Array<number>(16);
      const step = Math.max(1, Math.floor(data.length / 16));
      for (let i = 0; i < 16; i += 1) {
        const v = data[Math.min(data.length - 1, i * step)] / 255;
        next[i] = Math.max(0.08, Math.min(1, v * 1.35));
      }
      setLevels(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const startTimer = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
    }, 1000);
  };

  const handleStart = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is not supported in this browser or WebView.');
      return;
    }

    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setRecordedFile(null);
    onFileReady(null);
    elapsedRef.current = 0;
    setElapsedSec(0);
    chunksRef.current = [];

    try {
      const constraints: MediaStreamConstraints = {
        audio: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
        video: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      void refreshDevices();

      const mimeType = pickSupportedAudioMimeType();
      mimeRef.current = mimeType;
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const capturedChunks = [...chunksRef.current];
        const capturedMime = recorder.mimeType || mimeRef.current || '';
        const capturedDuration = elapsedRef.current;
        stopMeterAndTracks();
        onRecordingStateChange?.(false);

        if (capturedChunks.length === 0) {
          setPhase('idle');
          return;
        }

        setPhase('processing');
        void finalizeRecording(capturedChunks, capturedMime, capturedDuration)
          .then(({ file, durationSec, isWav: wavFlag }) => {
            const url = URL.createObjectURL(file);
            setRecordedFile(file);
            setPreviewUrl(url);
            setElapsedSec(durationSec);
            setIsWav(wavFlag);
            setPhase('ready');
            onFileReady(file, durationSec);
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : 'Failed to finalize recording.');
            setPhase('idle');
          });
      };

      recorder.start(500);
      startAnalyser(stream);
      startTimer();
      setPhase('recording');
      onRecordingStateChange?.(true);
    } catch (err) {
      stopMeterAndTracks();
      onRecordingStateChange?.(false);
      const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
      setError(
        msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('notallowed')
          ? 'Microphone access was blocked. Allow microphone access in macOS System Settings -> Privacy & Security -> Microphone, then try again.'
          : msg,
      );
    }
  };

  const handlePauseResume = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording' && typeof rec.pause === 'function') {
      rec.pause();
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setPhase('paused');
    } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
      rec.resume();
      startTimer();
      setPhase('recording');
    }
  };

  const handleStop = () => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  };

  const handleReset = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setRecordedFile(null);
    setElapsedSec(0);
    elapsedRef.current = 0;
    setError(null);
    setPhase('idle');
    onFileReady(null);
  };

  const handleDownload = () => {
    if (!recordedFile || !previewUrl) return;
    const a = document.createElement('a');
    a.href = previewUrl;
    a.download = recordedFile.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="space-y-3.5">
      {!transcriptionProvider && (
        <div
          className="p-3.5 rounded-[18px] text-[13px] flex flex-wrap items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'var(--bg-parchment)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>
            No transcription provider configured yet. You can record and download audio now, or add an OpenAI Whisper / Gemini key to transcribe &amp; index.
          </span>
          <button
            type="button"
            onClick={onOpenProviderSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-semibold press-scale"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--accent-blue)',
            }}
          >
            <Settings className="w-3.5 h-3.5" />
            Configure keys
          </button>
        </div>
      )}

      {devices.length > 1 && (
        <div>
          <label
            htmlFor="recorder-mic-select"
            className="block text-[12px] font-semibold mb-1"
            style={{ color: 'var(--ink-muted)' }}
          >
            Microphone input
          </label>
          <select
            id="recorder-mic-select"
            value={selectedDeviceId}
            disabled={phase === 'recording' || phase === 'paused'}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="w-full px-3.5 py-2 rounded-[11px] border text-[13px] outline-none"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          >
            <option value="">Default system microphone</option>
            {devices.map((d, idx) => (
              <option key={d.deviceId || idx} value={d.deviceId}>
                {d.label || `Microphone ${idx + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      <div
        className="rounded-[18px] p-4 space-y-3.5 border"
        style={{
          backgroundColor: 'var(--bg-parchment)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="w-2.5 h-2.5 rounded-full inline-block"
              style={{
                backgroundColor:
                  phase === 'recording'
                    ? 'var(--accent-danger)'
                    : phase === 'ready'
                      ? 'var(--accent-blue)'
                      : 'var(--ink-muted)',
              }}
            />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {phase === 'idle' && 'Ready to record'}
              {phase === 'recording' && 'Recording microphone…'}
              {phase === 'paused' && 'Recording paused'}
              {phase === 'processing' && 'Preparing audio…'}
              {phase === 'ready' && `Recording ready (${isWav ? '16 kHz WAV' : 'Audio'})`}
            </span>
          </div>
          <span
            className="font-mono-tabular text-[15px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {formatClock(elapsedSec)}
          </span>
        </div>

        {/* Live level meter */}
        <div
          aria-hidden="true"
          className="h-10 px-2 rounded-[11px] flex items-center justify-between gap-1"
          style={{ backgroundColor: 'var(--bg-canvas)' }}
        >
          {levels.map((lv, idx) => (
            <span
              key={idx}
              className="flex-1 rounded-full transition-[height] duration-75"
              style={{
                height: `${Math.round(lv * 100)}%`,
                backgroundColor:
                  phase === 'recording' ? 'var(--accent-danger)' : 'var(--accent-blue)',
                opacity: phase === 'recording' ? 0.9 : 0.3,
              }}
            />
          ))}
        </div>

        {phase === 'ready' && previewUrl && (
          <audio controls src={previewUrl} className="w-full h-10" />
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {phase === 'idle' && (
              <button
                type="button"
                onClick={() => void handleStart()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold text-white press-scale"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                <Mic className="w-3.5 h-3.5" />
                Start recording
              </button>
            )}

            {(phase === 'recording' || phase === 'paused') && (
              <>
                <button
                  type="button"
                  onClick={handlePauseResume}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  {phase === 'recording' ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      Pause
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      Resume
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold text-white press-scale"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop
                </button>
              </>
            )}

            {phase === 'ready' && (
              <>
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Re-record
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  Save file
                </button>
              </>
            )}
          </div>

          {recordedFile && (
            <span className="text-[12px] font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
              {(recordedFile.size / (1024 * 1024)).toFixed(2)} MB
            </span>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 rounded-[11px] text-[13px]"
          style={{
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
