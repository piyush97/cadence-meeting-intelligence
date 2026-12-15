import { useRef, useState, type FormEvent } from 'react';
import { FileAudio, FileText, FolderOpen, Upload, X } from 'lucide-react';
import { ingestTranscriptForm, uploadAudioMeeting } from '../lib/api';
import { isTauriDesktop, pickNativeTranscriptFile } from '../lib/platform';
import { useModalDialog } from '../lib/useDialog';
import type { MeetingDetail } from '../types/api';

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
  onIngested: (meeting: MeetingDetail) => void;
}

type IngestTab = 'file' | 'paste' | 'audio';

export function UploadModal({ open, onClose, onIngested }: UploadModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useModalDialog(dialogRef, open, onClose);

  const [tab, setTab] = useState<IngestTab>('file');
  const [title, setTitle] = useState('');
  const [meetingDate, setMeetingDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [pastedText, setPastedText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [nativeFilename, setNativeFilename] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const desktop = isTauriDesktop();

  const handlePickNative = async () => {
    setError(null);
    try {
      const picked = await pickNativeTranscriptFile();
      if (!picked) return;
      setNativeFilename(picked.filename);
      setPastedText(picked.content);
      if (!title.trim()) {
        setTitle(picked.filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
      }
      setTab('paste');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open native file dialog');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      let created: MeetingDetail;
      if (tab === 'audio') {
        if (!selectedFile) {
          throw new Error('Select an audio recording (.mp3, .wav, .m4a, .webm) first.');
        }
        created = await uploadAudioMeeting({
          file: selectedFile,
          title: title.trim() || undefined,
          meetingDate,
        });
      } else if (tab === 'file') {
        if (!selectedFile) {
          throw new Error('Choose a transcript file (.txt, .vtt, .srt, .md) first.');
        }
        created = await ingestTranscriptForm({
          file: selectedFile,
          title: title.trim() || undefined,
          meetingDate,
        });
      } else {
        if (!pastedText.trim()) {
          throw new Error('Paste transcript content with speaker turns first.');
        }
        created = await ingestTranscriptForm({
          title: title.trim() || 'Team Meeting',
          meetingDate,
          transcriptText: pastedText,
        });
      }
      setTitle('');
      setPastedText('');
      setSelectedFile(null);
      setNativeFilename(null);
      onIngested(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ingestion failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="ingest-dialog-title"
      className="p-0"
    >
      <div className="flex flex-col">
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h1 id="ingest-dialog-title" className="text-base font-semibold m-0">
            Ingest meeting transcript or audio
          </h1>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close ingest dialog"
            className="p-1.5 rounded-lg border hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-lg border text-xs font-medium"
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-canvas)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setTab('file');
                setError(null);
              }}
              className="py-1.5 px-2 rounded-md inline-flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: tab === 'file' ? 'var(--bg-surface)' : 'transparent',
                color: tab === 'file' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              <Upload className="w-3.5 h-3.5" />
              Transcript file
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('paste');
                setError(null);
              }}
              className="py-1.5 px-2 rounded-md inline-flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: tab === 'paste' ? 'var(--bg-surface)' : 'transparent',
                color: tab === 'paste' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              <FileText className="w-3.5 h-3.5" />
              Paste text
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('audio');
                setError(null);
              }}
              className="py-1.5 px-2 rounded-md inline-flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: tab === 'audio' ? 'var(--bg-surface)' : 'transparent',
                color: tab === 'audio' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              <FileAudio className="w-3.5 h-3.5" />
              Audio (Voice)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="ingest-title"
                className="block text-xs font-medium mb-1"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Meeting title
              </label>
              <input
                id="ingest-title"
                type="text"
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Q1 Payments Architecture Sync"
                className="w-full px-3 py-2 rounded-lg border text-sm"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
            <div>
              <label
                htmlFor="ingest-date"
                className="block text-xs font-medium mb-1"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Meeting date
              </label>
              <input
                id="ingest-date"
                type="date"
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm font-mono-tabular"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
          </div>

          {tab === 'file' && (
            <div className="space-y-2">
              <label
                htmlFor="transcript-file-input"
                className="block text-xs font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Select `.txt`, `.vtt`, `.srt`, or `.md` transcript
              </label>
              <input
                id="transcript-file-input"
                type="file"
                accept=".txt,.vtt,.srt,.md"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full text-xs file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:text-xs file:font-medium"
              />
              {desktop && (
                <button
                  type="button"
                  onClick={() => void handlePickNative()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--bg-subtle)',
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Browse with native Rust dialog
                </button>
              )}
            </div>
          )}

          {tab === 'paste' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="transcript-paste-input"
                  className="block text-xs font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  Speaker-labeled transcript
                </label>
                {nativeFilename && (
                  <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--accent-teal)' }}>
                    Loaded: {nativeFilename}
                  </span>
                )}
              </div>
              <textarea
                id="transcript-paste-input"
                rows={7}
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                placeholder={`[00:00] Maya Chen: Let's lock the API timeout policy.\n[00:25] Devon Park: I will ship the circuit breaker fix by Friday.`}
                className="w-full p-3 rounded-lg border text-xs font-mono-tabular leading-relaxed"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
          )}

          {tab === 'audio' && (
            <div className="space-y-2">
              <label
                htmlFor="audio-file-input"
                className="block text-xs font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Upload recording (`.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, `.flac`)
              </label>
              <input
                id="audio-file-input"
                type="file"
                accept=".mp3,.wav,.m4a,.webm,.ogg,.flac,audio/*"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full text-xs file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:text-xs file:font-medium"
              />
              <p className="text-xs m-0" style={{ color: 'var(--ink-muted)' }}>
                Normalizes audio with ffmpeg and transcribes via Whisper (`OPENAI_API_KEY`) or Gemini (`GEMINI_API_KEY`).
              </p>
            </div>
          )}

          {error && (
            <div
              className="p-3 rounded-lg border text-xs"
              style={{
                borderColor: 'var(--accent-rose)',
                backgroundColor: 'var(--accent-rose-soft)',
                color: 'var(--accent-rose)',
              }}
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="px-3.5 py-2 rounded-lg border text-xs font-medium"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-cobalt)' }}
            >
              {submitting ? 'Processing…' : tab === 'audio' ? 'Transcribe & index' : 'Ingest & index'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
