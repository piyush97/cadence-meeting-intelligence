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
    <dialog ref={dialogRef} closedby="any" aria-labelledby="ingest-dialog-title">
      <div className="flex flex-col">
        <div
          className="px-6 py-5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-soft)' }}
        >
          <h1 id="ingest-dialog-title" className="text-[20px] font-semibold m-0 font-display-tight">
            Add meeting transcript or audio
          </h1>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close ingest dialog"
            className="w-8 h-8 rounded-full flex items-center justify-center press-scale"
            style={{
              backgroundColor: 'var(--bg-parchment)',
              color: 'var(--ink-primary)',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-full text-[13px]"
            style={{ backgroundColor: 'var(--bg-parchment)' }}
          >
            {(
              [
                { id: 'file', label: 'Transcript file', Icon: Upload },
                { id: 'paste', label: 'Paste text', Icon: FileText },
                { id: 'audio', label: 'Audio', Icon: FileAudio },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTab(id);
                    setError(null);
                  }}
                  className="py-1.5 px-3 rounded-full inline-flex items-center justify-center gap-1.5 press-scale"
                  style={{
                    fontWeight: active ? 600 : 400,
                    backgroundColor: active ? 'var(--bg-canvas)' : 'transparent',
                    color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="ingest-title"
                className="block text-[12px] font-semibold mb-1.5"
                style={{ color: 'var(--ink-muted)' }}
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
                className="w-full px-3.5 py-2.5 rounded-[11px] border text-[14px] outline-none"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-parchment)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
            <div>
              <label
                htmlFor="ingest-date"
                className="block text-[12px] font-semibold mb-1.5"
                style={{ color: 'var(--ink-muted)' }}
              >
                Meeting date
              </label>
              <input
                id="ingest-date"
                type="date"
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-[11px] border text-[14px] font-mono-tabular outline-none"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-parchment)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
          </div>

          {tab === 'file' && (
            <div className="space-y-3">
              <label
                htmlFor="transcript-file-input"
                className="block text-[13px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Choose a `.txt`, `.vtt`, `.srt`, or `.md` file
              </label>
              <input
                id="transcript-file-input"
                type="file"
                accept=".txt,.vtt,.srt,.md"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full text-[13px] file:mr-3 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-[13px] file:font-semibold file:cursor-pointer"
              />
              {desktop && (
                <button
                  type="button"
                  onClick={() => void handlePickNative()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold press-scale"
                  style={{
                    backgroundColor: 'var(--bg-parchment)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-blue)' }} />
                  Browse with native file picker
                </button>
              )}
            </div>
          )}

          {tab === 'paste' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="transcript-paste-input"
                  className="block text-[12px] font-semibold"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  Speaker-labeled transcript
                </label>
                {nativeFilename && (
                  <span
                    className="text-[12px] font-mono-tabular"
                    style={{ color: 'var(--accent-blue)' }}
                  >
                    {nativeFilename}
                  </span>
                )}
              </div>
              <textarea
                id="transcript-paste-input"
                rows={7}
                value={pastedText}
                onChange={(e) => setPastedText(e.target.value)}
                placeholder={`[00:00] Maya Chen: Let's lock the API timeout policy.\n[00:25] Devon Park: I will ship the circuit breaker fix by Friday.`}
                className="w-full p-3.5 rounded-[11px] border text-[13px] font-mono-tabular leading-relaxed outline-none"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-parchment)',
                  color: 'var(--ink-primary)',
                }}
              />
            </div>
          )}

          {tab === 'audio' && (
            <div className="space-y-2.5">
              <label
                htmlFor="audio-file-input"
                className="block text-[13px]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                Choose an audio file (`.mp3`, `.wav`, `.m4a`, `.webm`, `.ogg`, `.flac`)
              </label>
              <input
                id="audio-file-input"
                type="file"
                accept=".mp3,.wav,.m4a,.webm,.ogg,.flac,audio/*"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full text-[13px] file:mr-3 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-[13px] file:font-semibold file:cursor-pointer"
              />
              <p className="text-[12px] m-0" style={{ color: 'var(--ink-muted)' }}>
                Normalizes audio with ffmpeg and transcribes using OpenAI Whisper or Gemini.
              </p>
            </div>
          )}

          {error && (
            <div
              className="p-3.5 rounded-[11px] text-[13px]"
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="px-4 py-2 rounded-full text-[14px] press-scale"
              style={{
                backgroundColor: 'var(--bg-parchment)',
                color: 'var(--ink-secondary)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 rounded-full text-[14px] font-semibold text-white press-scale disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent-blue)' }}
            >
              {submitting ? 'Processing…' : tab === 'audio' ? 'Transcribe & index' : 'Add & index'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
