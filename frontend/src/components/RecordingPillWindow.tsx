import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  GripVertical,
  Mic,
  Pause,
  Play,
  Square,
  X,
} from 'lucide-react';
import { uploadAudioMeeting } from '../lib/api';
import {
  computeMeterLevels,
  finalizeRecording,
  loadPreferredMicId,
  pickSupportedAudioMimeType,
  requestMicrophoneStream,
} from '../lib/audioRecorder';
import {
  consumePendingPillAction,
  emitMeetingIndexed,
  getSidecarStatus,
  hasCustomApiBaseUrl,
  hideNamedWindow,
  isTauriDesktop,
  listenDesktopEvent,
  setDetectedSidecarBaseUrl,
  showMainWindow,
} from '../lib/platform';

type PillPhase = 'idle' | 'recording' | 'paused' | 'processing' | 'done' | 'error';

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function RecordingPillWindow() {
  const [phase, setPhase] = useState<PillPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array(12).fill(0.08));
  const [statusNote, setStatusNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fallbackFile, setFallbackFile] = useState<File | null>(null);

  const phaseRef = useRef<PillPhase>('idle');
  // A start is in flight between the toggle and getUserMedia resolving; a
  // second toggle (or dismiss) during that window cancels it instead of
  // opening a second capture.
  const startingRef = useRef(false);
  const cancelStartRef = useRef(false);
  const pausedRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const muteGainRef = useRef<GainNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const elapsedRef = useRef(0);
  const mimeRef = useRef('');

  const updatePhase = useCallback((next: PillPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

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
    setLevels(new Array(12).fill(0.08));
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
    }, 1000);
  }, []);

  const uploadRecordedFile = useCallback(
    async (file: File) => {
      updatePhase('processing');
      setStatusNote('Transcribing…');
      setErrorMsg(null);
      try {
        const now = new Date();
        const meetingDate = now.toISOString().slice(0, 10);
        const title = `Meeting ${now.toISOString().slice(0, 16).replace('T', ' ')}`;
        const detail = await uploadAudioMeeting({ file, title, meetingDate });
        setFallbackFile(null);
        await emitMeetingIndexed({ meetingId: detail.id, title: detail.title });
        setStatusNote(`Indexed · ${detail.decision_count} decisions`);
        updatePhase('done');
        if (isTauriDesktop()) {
          hideTimerRef.current = window.setTimeout(() => {
            void hideNamedWindow('pill');
            updatePhase('idle');
            setStatusNote('');
          }, 3500);
        }
      } catch (err) {
        setFallbackFile(file);
        updatePhase('error');
        setErrorMsg(err instanceof Error ? err.message : 'Upload or transcription failed.');
      }
    },
    [updatePhase],
  );

  const startRecording = useCallback(async () => {
    if (
      startingRef.current ||
      phaseRef.current === 'recording' ||
      phaseRef.current === 'paused' ||
      phaseRef.current === 'processing'
    ) {
      return;
    }
    startingRef.current = true;
    cancelStartRef.current = false;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    setErrorMsg(null);
    setStatusNote('');
    setFallbackFile(null);
    elapsedRef.current = 0;
    setElapsedSec(0);
    chunksRef.current = [];
    pausedRef.current = false;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const ctx = AudioCtx ? new AudioCtx() : null;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    try {
      if (isTauriDesktop() && !hasCustomApiBaseUrl()) {
        const sc = await getSidecarStatus();
        if (sc?.base_url) setDetectedSidecarBaseUrl(sc.base_url);
      }

      const stream = await requestMicrophoneStream(loadPreferredMicId());
      if (cancelStartRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        if (ctx) void ctx.close().catch(() => undefined);
        updatePhase('idle');
        if (isTauriDesktop()) void hideNamedWindow('pill');
        return;
      }
      streamRef.current = stream;

      if (ctx) {
        audioCtxRef.current = ctx;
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
            setLevels(new Array(12).fill(0.08));
          } else {
            const { levels: nextLevels } = computeMeterLevels(analyser, timeBuf, freqBuf, 12);
            setLevels(nextLevels);
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }

      const mimeType = pickSupportedAudioMimeType();
      mimeRef.current = mimeType;
      let rec: MediaRecorder;
      try {
        rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch {
        rec = new MediaRecorder(stream);
        mimeRef.current = rec.mimeType || '';
      }
      recorderRef.current = rec;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      rec.onerror = () => {
        stopMeterAndTracks();
        updatePhase('error');
        setErrorMsg('Browser media recorder failed.');
      };

      rec.onstop = () => {
        const capturedChunks = [...chunksRef.current];
        const capturedMime = rec.mimeType || mimeRef.current || '';
        const capturedDuration = elapsedRef.current;
        stopMeterAndTracks();

        if (capturedChunks.length === 0) {
          updatePhase('error');
          setErrorMsg('No audio data captured.');
          return;
        }

        updatePhase('processing');
        setStatusNote('Transcribing…');
        void (async () => {
          const { file } = await finalizeRecording(capturedChunks, capturedMime, capturedDuration);
          await uploadRecordedFile(file);
        })();
      };

      rec.start(500);
      startTimer();
      updatePhase('recording');
    } catch (err) {
      if (ctx) void ctx.close().catch(() => undefined);
      stopMeterAndTracks();
      updatePhase('error');
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start microphone recording.');
    } finally {
      startingRef.current = false;
    }
  }, [startTimer, stopMeterAndTracks, updatePhase, uploadRecordedFile]);

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  }, []);

  const handlePauseResume = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording' && typeof rec.pause === 'function') {
      rec.pause();
      pausedRef.current = true;
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      updatePhase('paused');
    } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
      rec.resume();
      pausedRef.current = false;
      startTimer();
      updatePhase('recording');
    }
  };

  const handleToggleTrigger = useCallback(() => {
    const cur = phaseRef.current;
    if (startingRef.current) {
      cancelStartRef.current = true;
    } else if (cur === 'idle' || cur === 'done' || cur === 'error') {
      void startRecording();
    } else if (cur === 'recording' || cur === 'paused') {
      stopRecording();
    }
  }, [startRecording, stopRecording]);

  useEffect(() => {
    if (isTauriDesktop() && !hasCustomApiBaseUrl()) {
      void getSidecarStatus().then((sc) => {
        if (sc?.base_url) setDetectedSidecarBaseUrl(sc.base_url);
      });
    }

    // Consume a toggle queued before this webview loaded only once the live
    // listener exists; the shell delivers each toggle through exactly one of
    // the two channels.
    const unlisten = listenDesktopEvent<string>(
      'cadence://toggle-record',
      () => handleToggleTrigger(),
      () => {
        void consumePendingPillAction().then((action) => {
          if (action === 'toggle') handleToggleTrigger();
        });
      },
    );

    return () => {
      unlisten();
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      cancelStartRef.current = true;
      if (recorderRef.current) recorderRef.current.onstop = null;
      stopMeterAndTracks();
    };
  }, [handleToggleTrigger, stopMeterAndTracks]);

  const handleSaveFallbackWav = () => {
    if (!fallbackFile) return;
    const url = URL.createObjectURL(fallbackFile);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackFile.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDismiss = () => {
    cancelStartRef.current = true;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop errors
      }
    }
    stopMeterAndTracks();
    updatePhase('idle');
    setErrorMsg(null);
    setFallbackFile(null);
    if (isTauriDesktop()) {
      void hideNamedWindow('pill');
    }
  };

  return (
    <div
      data-tauri-drag-region
      className="h-screen w-screen flex items-center justify-between gap-2.5 px-3 border rounded-[18px] overflow-hidden select-none"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-primary)',
      }}
    >
      <div className="flex items-center gap-2 min-w-0 shrink-0" data-tauri-drag-region>
        <GripVertical className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={{
            backgroundColor:
              phase === 'recording'
                ? 'var(--accent-danger)'
                : phase === 'error'
                  ? 'var(--accent-danger)'
                  : phase === 'processing' || phase === 'done'
                    ? 'var(--accent-blue)'
                    : 'var(--ink-muted)',
          }}
        />
      </div>

      {phase === 'error' ? (
        <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold truncate" style={{ color: 'var(--accent-danger)' }} title={errorMsg || ''}>
            {errorMsg || 'Capture failed'}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {fallbackFile && (
              <button
                type="button"
                onClick={() => void uploadRecordedFile(fallbackFile)}
                title="Retry transcription and indexing"
                aria-label="Retry transcription and indexing"
                className="h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 press-scale"
                style={{ backgroundColor: 'var(--accent-blue)', color: 'var(--bg-canvas)' }}
              >
                Retry
              </button>
            )}
            {fallbackFile && (
              <button
                type="button"
                onClick={handleSaveFallbackWav}
                title="Save recorded WAV"
                aria-label="Save recorded WAV"
                className="h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 press-scale"
                style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--accent-blue)' }}
              >
                <Download className="w-3 h-3" aria-hidden="true" />
                Save WAV
              </button>
            )}
            <button
              type="button"
              onClick={() => void showMainWindow()}
              title="Open Cadence"
              aria-label="Open Cadence"
              className="h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 press-scale"
              style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-primary)' }}
            >
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
              Open
            </button>
          </div>
        </div>
      ) : phase === 'processing' || phase === 'done' ? (
        <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold truncate" style={{ color: 'var(--accent-blue)' }}>
            {statusNote || 'Processing…'}
          </span>
          {phase === 'done' && (
            <button
              type="button"
              onClick={() => void showMainWindow()}
              className="h-7 px-2.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 press-scale shrink-0"
              style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--accent-blue)' }}
            >
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
              Open
            </button>
          )}
        </div>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="flex-1 h-8 px-1.5 rounded-[11px] flex items-center justify-between gap-0.5 min-w-[76px]"
            style={{ backgroundColor: 'var(--bg-parchment)' }}
          >
            {levels.map((lv, idx) => (
              <span
                key={idx}
                className="flex-1 rounded-full transition-[height] duration-75"
                style={{
                  height: `${Math.round(lv * 100)}%`,
                  backgroundColor:
                    phase === 'recording' ? 'var(--accent-danger)' : 'var(--accent-blue)',
                  opacity: phase === 'recording' ? 0.9 : 0.35,
                }}
              />
            ))}
          </div>

          <span className="font-mono-tabular text-[13px] font-semibold shrink-0">
            {formatClock(elapsedSec)}
          </span>

          <div className="flex items-center gap-1.5 shrink-0">
            {phase === 'idle' ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                aria-label="Start recording"
                className="h-8 px-3 rounded-full text-[12px] font-semibold text-white inline-flex items-center gap-1 press-scale"
                style={{ backgroundColor: 'var(--accent-blue)' }}
              >
                <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                Record
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handlePauseResume}
                  aria-label={phase === 'recording' ? 'Pause recording' : 'Resume recording'}
                  className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
                  style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-primary)' }}
                >
                  {phase === 'recording' ? (
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={stopRecording}
                  aria-label="Stop and index meeting"
                  className="h-8 px-3 rounded-full text-[12px] font-semibold text-white inline-flex items-center gap-1 press-scale"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  Stop
                </button>
              </>
            )}
          </div>
        </>
      )}

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Hide floating recorder"
        className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 press-scale"
        style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-secondary)' }}
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
