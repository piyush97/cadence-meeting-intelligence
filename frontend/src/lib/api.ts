import { getApiBaseUrl } from './platform';
import type {
  ActionItem,
  ChatResponse,
  HealthInfo,
  MeetingDetail,
  MeetingSummary,
  MetricsInfo,
  ProviderModelsResponse,
  ProviderProtocol,
  ProviderSettingsOut,
  ProviderSettingsSaveResponse,
  ProviderSettingsUpdatePayload,
  ProviderTestResponse,
  QueryTrace,
} from '../types/api';

function apiUrl(path: string): string {
  const base = getApiBaseUrl();
  return `${base}${path}`;
}

async function handleJson<T>(resp: Response): Promise<T> {
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const err = await resp.json();
      if (err && typeof err.detail === 'string') {
        detail = err.detail;
      }
    } catch {
      // Ignore parse failures
    }
    throw new Error(detail);
  }
  return (await resp.json()) as T;
}

export async function fetchHealth(): Promise<HealthInfo> {
  const resp = await fetch(apiUrl('/api/health'));
  return handleJson<HealthInfo>(resp);
}

export async function fetchMetrics(): Promise<MetricsInfo> {
  const resp = await fetch(apiUrl('/api/metrics'));
  return handleJson<MetricsInfo>(resp);
}

export async function fetchMeetings(): Promise<MeetingSummary[]> {
  const resp = await fetch(apiUrl('/api/meetings'));
  return handleJson<MeetingSummary[]>(resp);
}

export async function fetchMeetingDetail(meetingId: string): Promise<MeetingDetail> {
  const resp = await fetch(apiUrl(`/api/meetings/${encodeURIComponent(meetingId)}`));
  return handleJson<MeetingDetail>(resp);
}

export async function deleteMeeting(meetingId: string): Promise<void> {
  const resp = await fetch(apiUrl(`/api/meetings/${encodeURIComponent(meetingId)}`), {
    method: 'DELETE',
  });
  await handleJson<{ deleted: boolean }>(resp);
}

export async function ingestTranscriptForm(params: {
  title?: string;
  meetingDate?: string;
  transcriptText?: string;
  file?: File;
}): Promise<MeetingDetail> {
  const form = new FormData();
  if (params.title) form.append('title', params.title);
  if (params.meetingDate) form.append('meeting_date', params.meetingDate);
  if (params.transcriptText) form.append('transcript_text', params.transcriptText);
  if (params.file) form.append('file', params.file);

  const resp = await fetch(apiUrl('/api/meetings/ingest'), {
    method: 'POST',
    body: form,
  });
  return handleJson<MeetingDetail>(resp);
}

export async function uploadAudioMeeting(params: {
  file: File;
  title?: string;
  meetingDate?: string;
}): Promise<MeetingDetail> {
  const form = new FormData();
  form.append('file', params.file);
  if (params.title) form.append('title', params.title);
  if (params.meetingDate) form.append('meeting_date', params.meetingDate);

  const resp = await fetch(apiUrl('/api/meetings/upload-audio'), {
    method: 'POST',
    body: form,
  });
  return handleJson<MeetingDetail>(resp);
}

export async function patchActionItemStatus(
  actionId: string,
  status: 'open' | 'done',
): Promise<ActionItem> {
  const resp = await fetch(apiUrl(`/api/action-items/${encodeURIComponent(actionId)}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  return handleJson<ActionItem>(resp);
}

export async function sendChatQuery(params: {
  query: string;
  conversationId?: string | null;
  meetingIds?: string[] | null;
  speaker?: string | null;
}): Promise<ChatResponse> {
  const resp = await fetch(apiUrl('/api/chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: params.query,
      conversation_id: params.conversationId || null,
      meeting_ids: params.meetingIds && params.meetingIds.length ? params.meetingIds : null,
      speaker: params.speaker || null,
    }),
  });
  return handleJson<ChatResponse>(resp);
}

export async function fetchTraces(): Promise<QueryTrace[]> {
  const resp = await fetch(apiUrl('/api/traces?limit=25'));
  return handleJson<QueryTrace[]>(resp);
}

export async function fetchProviderSettings(): Promise<ProviderSettingsOut> {
  const resp = await fetch(apiUrl('/api/settings/providers'));
  return handleJson<ProviderSettingsOut>(resp);
}

export async function saveProviderSettings(
  payload: ProviderSettingsUpdatePayload,
): Promise<ProviderSettingsSaveResponse> {
  const resp = await fetch(apiUrl('/api/settings/providers'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<ProviderSettingsSaveResponse>(resp);
}

export async function testProviderConnection(
  payload: ProviderSettingsUpdatePayload & {
    target: 'chat' | 'embeddings' | 'transcription';
  },
): Promise<ProviderTestResponse> {
  const resp = await fetch(apiUrl('/api/settings/providers/test'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<ProviderTestResponse>(resp);
}

export async function fetchProviderModels(payload: {
  protocol: ProviderProtocol;
  base_url: string;
  api_key?: string | null;
  section?: 'chat' | 'embeddings' | 'transcription';
}): Promise<ProviderModelsResponse> {
  const resp = await fetch(apiUrl('/api/settings/providers/models'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocol: payload.protocol,
      base_url: payload.base_url,
      api_key: payload.api_key ?? null,
      section: payload.section ?? 'chat',
    }),
  });
  return handleJson<ProviderModelsResponse>(resp);
}
