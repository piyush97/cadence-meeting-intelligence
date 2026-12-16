import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Download,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  Square,
} from 'lucide-react';
import {
  SILENCE_PEAK_THRESHOLD,
  computeMeterLevels,
  dedupeAudioInputDevices,
  finalizeRecording,
  pickSupportedAudioMimeType,
  requestMicrophoneStream,
  resolveAudioDeviceLabel,
  loadPreferredMicId,
  savePreferredMicId,
} from '../lib/audioRecorder';

interface AudioRecorderProps {
  active: boolean;
  transcriptionProvider: string | null;
  onFileReady: (file: File | null, durationSec?: number) => void;
  onRecordingStateChange?: (recording: boolean) => void;
  onOpenProviderSettings: () => void;
}

type RecorderPhase = 'idle' | 'testing' | 'recording' | 'paused' | 'processing' | 'ready';

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatMicError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  const msg = err instanceof Error ? err.message : '';
  const lower = `${name} ${msg}`.toLowerCase();

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    lower.includes('permission') ||
    lower.includes('notallowed')
  ) {
    return 'Microphone access was blocked. Allow microphone permission for this site in your browser address bar (and in system Privacy settings if using the desktop app), then try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect a microphone, click Refresh, and try again.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is busy or could not be opened by your system. Close other apps using the mic or choose a different input.';
  }
  return msg || 'Unable to access microphone.';
}

function createAudioContextSynced(): AudioContext | null {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  const ctx = new AudioCtx();
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  return ctx;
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
  const [allDevices, setAllDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => loadPreferredMicId());
  const [activeInputLabel, setActiveInputLabel] = useState<string | null>(null);
  const [trackMuted, setTrackMuted] = useState(false);
  const [noSignalWarning, setNoSignalWarning] = useState(false);
  const [recordedSilent, setRecordedSilent] = useState(false);
  const [levels, setLevels] = useState<number[]>(() => new Array(16).fill(0.08));
  const [recordedFile, setRecordedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isWav, setIsWav] = useState(true);

  const devices = useMemo(() => dedupeAudioInputDevices(allDevices), [allDevices]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const muteGainRef = useRef<GainNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const mimeRef = useRef('');
  const abortedRef = useRef(false);
  const peakSeenRef = useRef(0);
  const monitorStartedAtRef = useRef(0);
  const pausedRef = useRef(false);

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
      streamRef.current.getTracks().forEach((t) => {
        t.onmute = null;
        t.onunmute = null;
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }
    if (muteGainRef.current) {
      try {
        muteGainRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      muteGainRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setLevels(new Array(16).fill(0.08));
  }, []);

  const refreshDevices = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = list.filter((d) => d.kind === 'audioinput');
      setAllDevices(audioInputs);
      return audioInputs;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    if (active) {
      void refreshDevices();
      const mediaDevices = navigator.mediaDevices;
      const handleDeviceChange = () => {
        void refreshDevices();
      };
      mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
      return () => {
        mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
      };
    }

    abortedRef.current = true;
    pausedRef.current = false;
    const rec = mediaRecorderRef.current;
    if (rec) {
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.onerror = null;
      if (rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors on close
        }
      }
      mediaRecorderRef.current = null;
    }
    stopMeterAndTracks();
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setRecordedFile(null);
    setElapsedSec(0);
    elapsedRef.current = 0;
    setActiveInputLabel(null);
    setTrackMuted(false);
    setNoSignalWarning(false);
    setRecordedSilent(false);
    setPhase('idle');
    setError(null);
    onFileReady(null);
    onRecordingStateChange?.(false);
    return undefined;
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

  const attachAnalyser = useCallback((ctx: AudioContext | null, stream: MediaStream) => {
    if (!ctx) return;
    audioCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.65;

    const muteGain = ctx.createGain();
    muteGain.gain.value = 0;
    muteGainRef.current = muteGain;

    source.connect(analyser);
    analyser.connect(muteGain);
    muteGain.connect(ctx.destination);

    const timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    const tick = () => {
      if (pausedRef.current) {
        setLevels(new Array(16).fill(0.08));
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      const { levels: nextLevels, peak } = computeMeterLevels(analyser, timeBuf, freqBuf, 16);
      setLevels(nextLevels);

      if (peak > peakSeenRef.current) {
        peakSeenRef.current = peak;
      }
      if (peakSeenRef.current >= SILENCE_PEAK_THRESHOLD) {
        setNoSignalWarning(false);
      } else if (performance.now() - monitorStartedAtRef.current >= 2500) {
        setNoSignalWarning(true);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const startTimer = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
    }, 1000);
  };

  const attachTrackListeners = useCallback(
    (track: MediaStreamTrack | undefined, duringRecording: boolean) => {
      if (!track) return;
      setTrackMuted(track.muted);
      track.onmute = () => {
        setTrackMuted(true);
      };
      track.onunmute = () => {
        setTrackMuted(false);
        monitorStartedAtRef.current = performance.now();
      };
      track.onended = () => {
        if (duringRecording) {
          abortedRef.current = true;
          const rec = mediaRecorderRef.current;
          if (rec && rec.state !== 'inactive') {
            try {
              rec.stop();
            } catch {
              // Ignore stop errors after disconnect
            }
          }
          stopMeterAndTracks();
          onRecordingStateChange?.(false);
          setActiveInputLabel(null);
          setTrackMuted(false);
          setNoSignalWarning(false);
          setPhase('idle');
          setError('Microphone was disconnected during recording.');
        } else {
          stopMeterAndTracks();
          setActiveInputLabel(null);
          setTrackMuted(false);
          setNoSignalWarning(false);
          setPhase('idle');
          setError('Microphone was disconnected.');
        }
      };
    },
    [onRecordingStateChange, stopMeterAndTracks],
  );

  const startMicTest = async (deviceIdOverride?: string) => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Microphone access is not supported in this browser or WebView.');
      return;
    }

    stopMeterAndTracks();
    setNoSignalWarning(false);
    setTrackMuted(false);
    setRecordedSilent(false);
    peakSeenRef.current = 0;
    pausedRef.current = false;
    monitorStartedAtRef.current = performance.now();

    const ctx = createAudioContextSynced();
    const targetDevice = deviceIdOverride !== undefined ? deviceIdOverride : selectedDeviceId;

    try {
      const stream = await requestMicrophoneStream(targetDevice);
      streamRef.current = stream;
      const freshDevices = await refreshDevices();
      const track = stream.getAudioTracks()[0];
      setActiveInputLabel(resolveAudioDeviceLabel(track, freshDevices));
      attachTrackListeners(track, false);
      monitorStartedAtRef.current = performance.now();
      attachAnalyser(ctx, stream);
      setPhase('testing');
    } catch (err) {
      if (ctx) {
        void ctx.close().catch(() => undefined);
      }
      stopMeterAndTracks();
      setActiveInputLabel(null);
      setPhase('idle');
      setError(formatMicError(err));
    }
  };

  const handleToggleTest = () => {
    if (phase === 'testing') {
      stopMeterAndTracks();
      setActiveInputLabel(null);
      setTrackMuted(false);
      setNoSignalWarning(false);
      setPhase('idle');
      return;
    }
    void startMicTest();
  };

  const handleStart = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is not supported in this browser or WebView.');
      return;
    }

    if (phase === 'testing') {
      stopMeterAndTracks();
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
    abortedRef.current = false;
    pausedRef.current = false;
    peakSeenRef.current = 0;
    monitorStartedAtRef.current = performance.now();
    setNoSignalWarning(false);
    setRecordedSilent(false);
    setTrackMuted(false);

    const ctx = createAudioContextSynced();

    try {
      const stream = await requestMicrophoneStream(selectedDeviceId);
      streamRef.current = stream;
      const freshDevices = await refreshDevices();
      const track = stream.getAudioTracks()[0];
      setActiveInputLabel(resolveAudioDeviceLabel(track, freshDevices));
      attachTrackListeners(track, true);

      const mimeType = pickSupportedAudioMimeType();
      mimeRef.current = mimeType;
      let recorder: MediaRecorder;
      try {
        recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
        mimeRef.current = recorder.mimeType || '';
      }
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        abortedRef.current = true;
        stopMeterAndTracks();
        onRecordingStateChange?.(false);
        setActiveInputLabel(null);
        setTrackMuted(false);
        setNoSignalWarning(false);
        setPhase('idle');
        setError('Recording stopped because the browser media recorder encountered an error.');
      };

      recorder.onstop = () => {
        if (abortedRef.current) {
          return;
        }
        const capturedChunks = [...chunksRef.current];
        const capturedMime = recorder.mimeType || mimeRef.current || '';
        const capturedDuration = elapsedRef.current;
        stopMeterAndTracks();
        onRecordingStateChange?.(false);
        setActiveInputLabel(null);
        setTrackMuted(false);
        setNoSignalWarning(false);

        if (capturedChunks.length === 0) {
          setError(
            'No audio data was captured from the microphone. Check browser permissions and try selecting another input.',
          );
          setPhase('idle');
          return;
        }

        setPhase('processing');
        void finalizeRecording(capturedChunks, capturedMime, capturedDuration)
          .then(({ file, durationSec, isWav: wavFlag, isSilent }) => {
            if (abortedRef.current) return;
            const url = URL.createObjectURL(file);
            setRecordedFile(file);
            setPreviewUrl(url);
            setElapsedSec(durationSec);
            setIsWav(wavFlag);
            setRecordedSilent(isSilent);
            setPhase('ready');
            onFileReady(file, durationSec);
          })
          .catch((err) => {
            if (abortedRef.current) return;
            setError(err instanceof Error ? err.message : 'Failed to finalize recording.');
            setPhase('idle');
          });
      };

      recorder.start(500);
      monitorStartedAtRef.current = performance.now();
      attachAnalyser(ctx, stream);
      startTimer();
      setPhase('recording');
      onRecordingStateChange?.(true);
    } catch (err) {
      if (ctx) {
        void ctx.close().catch(() => undefined);
      }
      stopMeterAndTracks();
      onRecordingStateChange?.(false);
      setActiveInputLabel(null);
      setTrackMuted(false);
      setNoSignalWarning(false);
      setPhase('idle');
      setError(formatMicError(err));
    }
  };

  const handlePauseResume = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording' && typeof rec.pause === 'function') {
      rec.pause();
      pausedRef.current = true;
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setPhase('paused');
    } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
      rec.resume();
      pausedRef.current = false;
      if (peakSeenRef.current < SILENCE_PEAK_THRESHOLD) {
        monitorStartedAtRef.current = performance.now();
      }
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
    setRecordedSilent(false);
    setNoSignalWarning(false);
    setTrackMuted(false);
    setActiveInputLabel(null);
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

  const micSelectDisabled =
    phase === 'recording' || phase === 'paused' || phase === 'processing';
  const showActiveMeter = phase === 'recording' || phase === 'testing';
  const showSignalWarning =
    (phase === 'testing' || phase === 'recording') && (trackMuted || noSignalWarning);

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
            <Settings className="w-3.5 h-3.5" aria-hidden="true" />
            Configure keys
          </button>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="recorder-mic-select"
            className="block text-[12px] font-semibold"
            style={{ color: 'var(--ink-muted)' }}
          >
            Microphone input
          </label>
          <button
            type="button"
            disabled={micSelectDisabled}
            onClick={() => void refreshDevices()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-semibold press-scale disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--accent-blue)',
            }}
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            Refresh
          </button>
        </div>
        <select
          id="recorder-mic-select"
          value={selectedDeviceId}
          disabled={micSelectDisabled}
          aria-describedby="recorder-mic-hint"
          onChange={(e) => {
            const nextId = e.target.value;
            setSelectedDeviceId(nextId);
            savePreferredMicId(nextId);
            if (phase === 'testing') {
              void startMicTest(nextId);
            }
          }}
          className="w-full px-3.5 py-2 rounded-[11px] border text-[13px]"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-parchment)',
            color: 'var(--ink-primary)',
          }}
        >
          <option value="">Default system microphone</option>
          {devices.map((d, idx) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `Microphone ${idx + 1}`}
            </option>
          ))}
        </select>
        <p id="recorder-mic-hint" className="text-[12px] m-0" style={{ color: 'var(--ink-muted)' }}>
          {activeInputLabel
            ? `Active input: ${activeInputLabel}`
            : 'Choose a microphone or click Test mic to verify input before recording.'}
        </p>
      </div>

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
                    : phase === 'ready' || phase === 'testing'
                      ? 'var(--accent-blue)'
                      : 'var(--ink-muted)',
              }}
            />
            <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {phase === 'idle' && 'Ready to record'}
              {phase === 'testing' && 'Testing microphone…'}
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
                opacity: showActiveMeter ? 0.9 : 0.3,
              }}
            />
          ))}
        </div>

        {showSignalWarning && (
          <div
            role="status"
            aria-live="polite"
            className="p-3 rounded-[11px] text-[12px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            {trackMuted
              ? 'Microphone is muted by the OS or browser.'
              : 'No microphone signal detected yet — check mute or switch Microphone input above.'}
          </div>
        )}

        {phase === 'ready' && previewUrl && (
          <audio controls src={previewUrl} className="w-full h-10" />
        )}

        {phase === 'ready' && recordedSilent && (
          <div
            role="status"
            aria-live="polite"
            className="p-3 rounded-[11px] text-[12px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--ink-secondary)',
            }}
          >
            This recording appears silent (no microphone input detected). Play it back to check, or switch Microphone input and re-record.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {(phase === 'idle' || phase === 'testing') && (
              <>
                <button
                  type="button"
                  onClick={() => void handleStart()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold text-white press-scale"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                  Start recording
                </button>
                <button
                  type="button"
                  aria-pressed={phase === 'testing'}
                  onClick={handleToggleTest}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[13px] font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: phase === 'testing' ? 'var(--accent-blue)' : 'var(--ink-primary)',
                  }}
                >
                  <Activity className="w-3.5 h-3.5" aria-hidden="true" />
                  {phase === 'testing' ? 'Stop test' : 'Test mic'}
                </button>
              </>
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
                      <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                      Pause
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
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
                  <Square className="w-3.5 h-3.5" aria-hidden="true" />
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
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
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
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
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
