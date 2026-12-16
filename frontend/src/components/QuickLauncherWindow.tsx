import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  ExternalLink,
  FilePlus2,
  GripVertical,
  Mic,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { ingestTranscriptForm, streamChatQuery, transcribeAudioSnippet } from '../lib/api';
import {
  computeMeterLevels,
  finalizeRecording,
  loadPreferredMicId,
  pickSupportedAudioMimeType,
  requestMicrophoneStream,
} from '../lib/audioRecorder';
import {
  consumePendingLauncherMode,
  copyToClipboard,
  emitMeetingIndexed,
  emitOpenCitation,
  getSidecarStatus,
  hasCustomApiBaseUrl,
  hideNamedWindow,
  isTauriDesktop,
  listenDesktopEvent,
  setDetectedSidecarBaseUrl,
  showMainWindow,
} from '../lib/platform';
import type { Citation } from '../types/api';
import { renderFormattedText } from './FormattedAnswer';

type LauncherMode = 'dictate' | 'ask';
type DictatePhase = 'idle' | 'recording' | 'transcribing' | 'ready';

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function QuickLauncherWindow() {
  const [mode, setMode] = useState<LauncherMode>('dictate');

  // Dictate state
  const [dictatePhase, setDictatePhase] = useState<DictatePhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array(16).fill(0.08));
  const [transcript, setTranscript] = useState('');
  const [dictateError, setDictateError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copyAnnouncement, setCopyAnnouncement] = useState('');
  const [noteSaved, setNoteSaved] = useState(false);

  // Ask state
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState('');
  const [citations, setCitations] = useState<Citation[]>([]);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askStopped, setAskStopped] = useState(false);
  // Verification outcome of the final `done` event, shown like the main chat footer.
  const [askVerdict, setAskVerdict] = useState<'grounded' | 'abstained' | 'blocked' | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const muteGainRef = useRef<GainNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const elapsedRef = useRef(0);
  const mimeRef = useRef('');
  const copyTimerRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef('');
  const askAbortRef = useRef<AbortController | null>(null);
  const askInputRef = useRef<HTMLInputElement | null>(null);
  const startingRef = useRef(false);
  const cancelStartRef = useRef(false);
  const [failedDictation, setFailedDictation] = useState<File | null>(null);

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
    setLevels(new Array(16).fill(0.08));
  }, []);

  const reportCopy = useCallback((ok: boolean) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopyState(ok ? 'copied' : 'failed');
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastAnnouncementRef.current) {
      msg += '\u00A0';
    }
    lastAnnouncementRef.current = msg;
    setCopyAnnouncement('');
    requestAnimationFrame(() => setCopyAnnouncement(msg));

    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      setCopyAnnouncement('');
    }, 2000);
  }, []);

  /** Cancel any in-flight dictation without transcribing or touching the clipboard. */
  const discardDictation = useCallback(() => {
    cancelStartRef.current = true;
    const rec = recorderRef.current;
    if (rec) {
      rec.onstop = null;
      rec.ondataavailable = null;
      if (rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors
        }
      }
      recorderRef.current = null;
    }
    chunksRef.current = [];
    stopMeterAndTracks();
    setDictatePhase((prev) => (prev === 'recording' ? 'idle' : prev));
  }, [stopMeterAndTracks]);

  const transcribeDictation = useCallback(
    async (file: File) => {
      setDictatePhase('transcribing');
      setDictateError(null);
      try {
        const res = await transcribeAudioSnippet(file);
        const text = res.text.trim();
        setFailedDictation(null);
        setTranscript(text);
        setDictatePhase('ready');
        if (text) {
          const copied = await copyToClipboard(text);
          reportCopy(copied);
        }
      } catch (err) {
        // Keep the audio so a transient provider failure never loses the dictation.
        setFailedDictation(file);
        setDictatePhase('idle');
        setDictateError(err instanceof Error ? err.message : 'Dictation transcription failed.');
      }
    },
    [reportCopy],
  );

  useEffect(() => {
    if (isTauriDesktop() && !hasCustomApiBaseUrl()) {
      void getSidecarStatus().then((sc) => {
        if (sc?.base_url) setDetectedSidecarBaseUrl(sc.base_url);
      });
    }

    const unlisten = listenDesktopEvent<string>(
      'cadence://launcher-mode',
      (incoming) => {
        if (incoming === 'ask' || incoming === 'dictate') {
          setMode(incoming);
        }
      },
      () => {
        void consumePendingLauncherMode().then((pending) => {
          if (pending === 'ask' || pending === 'dictate') setMode(pending);
        });
      },
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTauriDesktop()) {
        e.preventDefault();
        askAbortRef.current?.abort();
        discardDictation();
        void hideNamedWindow('launcher');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unlisten();
      window.removeEventListener('keydown', onKeyDown);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      askAbortRef.current?.abort();
      discardDictation();
    };
  }, [discardDictation]);

  useEffect(() => {
    if (mode === 'ask') {
      requestAnimationFrame(() => askInputRef.current?.focus());
    }
  }, [mode]);

  const handleStartDictation = async () => {
    if (startingRef.current || recorderRef.current?.state === 'recording') return;
    startingRef.current = true;
    cancelStartRef.current = false;
    setFailedDictation(null);
    setDictateError(null);
    setNoteSaved(false);
    elapsedRef.current = 0;
    setElapsedSec(0);
    chunksRef.current = [];

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const ctx = AudioCtx ? new AudioCtx() : null;
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    try {
      const stream = await requestMicrophoneStream(loadPreferredMicId());
      if (cancelStartRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        if (ctx) void ctx.close().catch(() => undefined);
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
          const { levels: nextLevels } = computeMeterLevels(analyser, timeBuf, freqBuf, 16);
          setLevels(nextLevels);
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
        setDictatePhase('idle');
        setDictateError('Browser media recorder failed.');
      };

      rec.onstop = () => {
        const captured = [...chunksRef.current];
        const capMime = rec.mimeType || mimeRef.current || '';
        const capDuration = elapsedRef.current;
        stopMeterAndTracks();

        if (captured.length === 0) {
          setDictatePhase('idle');
          setDictateError('No audio captured.');
          return;
        }

        setDictatePhase('transcribing');
        void (async () => {
          try {
            const { file } = await finalizeRecording(captured, capMime, capDuration);
            await transcribeDictation(file);
          } catch (err) {
            setDictatePhase('idle');
            setDictateError(err instanceof Error ? err.message : 'Could not process the recording.');
          }
        })();
      };

      rec.start(400);
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSec(elapsedRef.current);
      }, 1000);
      setDictatePhase('recording');
    } catch (err) {
      if (ctx) void ctx.close().catch(() => undefined);
      stopMeterAndTracks();
      setDictatePhase('idle');
      setDictateError(err instanceof Error ? err.message : 'Unable to access microphone.');
    } finally {
      startingRef.current = false;
    }
  };

  const handleSaveFailedDictation = () => {
    if (!failedDictation) return;
    const url = URL.createObjectURL(failedDictation);
    const a = document.createElement('a');
    a.href = url;
    a.download = failedDictation.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleStopDictation = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  };

  const handleCopyTranscript = async () => {
    const ok = await copyToClipboard(transcript.trim());
    reportCopy(ok);
  };

  const handleSaveAsNote = async () => {
    const clean = transcript.trim();
    if (!clean) return;
    setDictateError(null);
    try {
      const now = new Date();
      const title = `Voice Note ${now.toISOString().slice(0, 16).replace('T', ' ')}`;
      const formatted = clean
        .split('\n')
        .map((line) => `[00:00] Speaker: ${line}`)
        .join('\n');
      const created = await ingestTranscriptForm({
        title,
        meetingDate: now.toISOString().slice(0, 10),
        transcriptText: formatted,
      });
      await emitMeetingIndexed({ meetingId: created.id, title: created.title });
      setNoteSaved(true);
    } catch (err) {
      setDictateError(err instanceof Error ? err.message : 'Failed to save voice note.');
    }
  };

  const handleAskSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q || asking) return;

    askAbortRef.current?.abort();
    const controller = new AbortController();
    askAbortRef.current = controller;

    setAsking(true);
    setAskError(null);
    setAskStopped(false);
    setAnswer('');
    setAskVerdict(null);
    setCitations([]);

    try {
      const finalResp = await streamChatQuery({
        query: q,
        signal: controller.signal,
        onSources: (ev) => setCitations(ev.citations),
        onDelta: (delta) => setAnswer((prev) => prev + delta),
        onDone: (resp) => {
          setAnswer(resp.answer);
          setCitations(resp.citations);
          setAskVerdict(
            !resp.trace.guardrails.input_passed ? 'blocked' : resp.trace.abstained ? 'abstained' : 'grounded',
          );
        },
      });
      if (finalResp === null) {
        setAskStopped(true);
      }
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Query failed.');
    } finally {
      if (askAbortRef.current === controller) {
        askAbortRef.current = null;
      }
      setAsking(false);
    }
  };

  const handleStopAsk = () => {
    askAbortRef.current?.abort();
    askAbortRef.current = null;
  };

  const handleCitationClick = (cit: Citation) => {
    if (isTauriDesktop()) {
      void emitOpenCitation(cit);
    } else {
      window.open('/', '_blank', 'noopener');
    }
  };

  const handleClose = () => {
    askAbortRef.current?.abort();
    discardDictation();
    if (isTauriDesktop()) {
      void hideNamedWindow('launcher');
    } else {
      window.close();
    }
  };

  return (
    <div
      className="h-screen w-screen flex flex-col border rounded-[18px] overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-primary)',
      }}
    >
      {/* Draggable Header with Tablist */}
      <div
        data-tauri-drag-region
        className="px-4 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--border-soft)', backgroundColor: 'var(--bg-parchment)' }}
      >
        <div role="tablist" aria-label="Launcher mode" className="flex items-center gap-1">
          {(
            [
              { id: 'dictate', label: 'Dictate' },
              { id: 'ask', label: 'Ask' },
            ] as const
          ).map(({ id, label }) => {
            const selected = mode === id;
            return (
              <button
                key={id}
                id={`launcher-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setMode(id)}
                className="relative px-3 py-1 rounded-[8px] text-[13px] press-scale"
                style={{
                  fontWeight: selected ? 600 : 400,
                  backgroundColor: selected ? 'var(--bg-canvas)' : 'transparent',
                  color: selected ? 'var(--accent-blue)' : 'var(--ink-muted)',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => (isTauriDesktop() ? void showMainWindow() : window.open('/', '_blank', 'noopener'))}
            aria-label="Open full Cadence window"
            title="Open Cadence"
            className="h-7 px-2.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1 press-scale"
            style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-secondary)' }}
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            Open
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close launcher"
            className="w-7 h-7 rounded-full flex items-center justify-center press-scale"
            style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Dictate Panel */}
      <div
        role="tabpanel"
        aria-labelledby="launcher-tab-dictate"
        hidden={mode !== 'dictate'}
        className="flex-1 p-4 flex flex-col gap-3 overflow-y-auto"
      >
        <div
          className="rounded-[18px] p-3.5 border flex items-center gap-3"
          style={{ backgroundColor: 'var(--bg-parchment)', borderColor: 'var(--border-hairline)' }}
        >
          <div
            aria-hidden="true"
            className="flex-1 h-9 px-2 rounded-[11px] flex items-center justify-between gap-1"
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            {levels.map((lv, idx) => (
              <span
                key={idx}
                className="flex-1 rounded-full transition-[height] duration-75"
                style={{
                  height: `${Math.round(lv * 100)}%`,
                  backgroundColor:
                    dictatePhase === 'recording' ? 'var(--accent-danger)' : 'var(--accent-blue)',
                  opacity: dictatePhase === 'recording' ? 0.9 : 0.3,
                }}
              />
            ))}
          </div>

          <span className="font-mono-tabular text-[13px] font-semibold">
            {formatClock(elapsedSec)}
          </span>

          {dictatePhase === 'recording' ? (
            <button
              type="button"
              onClick={handleStopDictation}
              className="h-9 px-4 rounded-full text-[13px] font-semibold text-white inline-flex items-center gap-1.5 press-scale"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={dictatePhase === 'transcribing'}
              onClick={() => void handleStartDictation()}
              className="h-9 px-4 rounded-full text-[13px] font-semibold text-white inline-flex items-center gap-1.5 press-scale disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              <Mic className="w-3.5 h-3.5" aria-hidden="true" />
              {dictatePhase === 'transcribing' ? 'Transcribing…' : 'Dictate'}
            </button>
          )}
        </div>

        <div className="flex-1 flex flex-col gap-2 min-h-0">
          <label htmlFor="launcher-dictation-text" className="text-[12px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
            Transcript (auto-copied to clipboard on stop)
          </label>
          <textarea
            id="launcher-dictation-text"
            value={transcript}
            onChange={(e) => {
              setTranscript(e.target.value);
              setNoteSaved(false);
            }}
            placeholder="Click Dictate, speak, and click Stop to transcribe straight to your clipboard…"
            className="flex-1 w-full p-3.5 rounded-[11px] border text-[14px] leading-relaxed resize-none"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          />
        </div>

        {dictateError && (
          <div
            role="alert"
            className="p-2.5 rounded-[11px] text-[12px]"
            style={{ backgroundColor: 'var(--accent-danger-soft)', color: 'var(--accent-danger)' }}
          >
            <p>{dictateError}</p>
            {failedDictation && (
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => void transcribeDictation(failedDictation)}
                  className="h-7 px-3 rounded-full text-[11px] font-semibold press-scale"
                  style={{ backgroundColor: 'var(--accent-blue)', color: 'var(--bg-canvas)' }}
                >
                  Retry transcription
                </button>
                <button
                  type="button"
                  onClick={handleSaveFailedDictation}
                  className="h-7 px-3 rounded-full text-[11px] font-semibold press-scale"
                  style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-primary)' }}
                >
                  Save WAV
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyTranscript()}
                aria-label="Copy transcript"
                className="h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 press-scale"
                style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--ink-primary)' }}
              >
                {copyState === 'copied' ? (
                  <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                Copy
              </button>
              <span
                role="status"
                aria-live="polite"
                className="text-[12px] font-semibold"
                style={{
                  color: copyState === 'failed' ? 'var(--accent-danger)' : 'var(--accent-blue)',
                  opacity: copyState === 'idle' ? 0 : 1,
                }}
              >
                {copyAnnouncement}
              </span>
            </span>

            {transcript.trim() && (
              <>
                <button
                  type="button"
                  onClick={() => void handleSaveAsNote()}
                  className="h-8 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 press-scale"
                  style={{ backgroundColor: 'var(--bg-parchment)', color: 'var(--accent-blue)' }}
                >
                  <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {noteSaved ? 'Saved to meetings' : 'Save as note'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTranscript('');
                    setNoteSaved(false);
                    setDictatePhase('idle');
                  }}
                  className="h-8 px-3 rounded-full text-[12px] inline-flex items-center gap-1 press-scale"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Clear
                </button>
              </>
            )}
          </div>
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            <GripVertical className="w-3 h-3 inline mr-0.5" aria-hidden="true" />
            Esc to hide
          </span>
        </div>
      </div>

      {/* Ask Panel */}
      <div
        role="tabpanel"
        aria-labelledby="launcher-tab-ask"
        hidden={mode !== 'ask'}
        className="flex-1 p-4 flex flex-col gap-3 min-h-0"
      >
        <form onSubmit={(e) => void handleAskSubmit(e)} className="flex items-center gap-2 shrink-0">
          <label htmlFor="launcher-ask-input" className="sr-only">
            Ask across your meetings
          </label>
          <input
            ref={askInputRef}
            id="launcher-ask-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask across all meetings…"
            className="flex-1 px-4 py-2.5 rounded-full border text-[14px]"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          />
          {asking ? (
            <button
              type="button"
              onClick={handleStopAsk}
              aria-label="Stop generating"
              className="w-9 h-9 rounded-full border flex items-center justify-center shrink-0 press-scale"
              style={{
                backgroundColor: 'var(--bg-parchment)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            >
              <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!query.trim()}
              aria-label="Ask"
              className="w-9 h-9 rounded-full text-white flex items-center justify-center shrink-0 press-scale disabled:opacity-35"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              <ArrowUp className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </form>

        <div
          className="flex-1 min-h-0 overflow-y-auto rounded-[18px] p-4 border space-y-3"
          style={{ backgroundColor: 'var(--bg-parchment)', borderColor: 'var(--border-hairline)' }}
        >
          {!answer && !asking && !askError && (
            <p className="text-[13px] m-0" style={{ color: 'var(--ink-muted)' }}>
              Grounded answers stream here with clickable citations into your transcripts.
            </p>
          )}
          {asking && !answer && (
            <div className="space-y-2" aria-label="Searching transcripts">
              <div className="skeleton-line h-3.5 w-[78%]" />
              <div className="skeleton-line h-3.5 w-[90%]" />
              <div className="skeleton-line h-3.5 w-[52%]" />
            </div>
          )}
          {answer && (
            <div>
              {renderFormattedText(answer, citations, handleCitationClick, 'text-[14px] leading-relaxed')}
              {asking && (
                <span
                  aria-hidden="true"
                  className="inline-block w-1.5 h-3.5 align-middle ml-1 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--accent-blue)' }}
                />
              )}
            </div>
          )}
          {askVerdict && !asking && (
            <div
              className="text-[11px] font-semibold"
              style={{
                color: askVerdict === 'blocked' ? 'var(--accent-danger)' : 'var(--ink-muted)',
              }}
            >
              {askVerdict === 'blocked'
                ? 'Blocked by guardrail'
                : askVerdict === 'abstained'
                  ? 'Abstained — insufficient transcript evidence'
                  : `Grounded · ${citations.length} source${citations.length === 1 ? '' : 's'}`}
            </div>
          )}
          {askStopped && (
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
              Stopped before completion
            </div>
          )}
          {citations.length > 0 && (
            <div className="pt-2 border-t flex flex-wrap gap-1.5" style={{ borderColor: 'var(--border-soft)' }}>
              {citations.map((cit) => (
                <button
                  key={cit.citation_key}
                  type="button"
                  onClick={() => handleCitationClick(cit)}
                  title={`${cit.meeting_title} · ${cit.speaker} (${cit.timestamp_label})`}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono-tabular font-semibold press-scale"
                  style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--accent-blue)' }}
                >
                  <span>{cit.citation_key}</span>
                  <span>{cit.timestamp_label}</span>
                  <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
          {askError && (
            <div
              role="alert"
              className="p-2.5 rounded-[11px] text-[12px]"
              style={{ backgroundColor: 'var(--accent-danger-soft)', color: 'var(--accent-danger)' }}
            >
              {askError}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
