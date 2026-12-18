import type {
  CustomTemplateDTO,
  InputSourceType,
  SessionDetailDTO,
  SessionDTO,
} from '../types/session';

export const GUEST_SESSIONS_STORAGE_KEY = 'minutly_guest_sessions_v1';
export const GUEST_TEMPLATES_STORAGE_KEY = 'minutly_guest_templates_v1';

export function loadGuestSessionDetails(): SessionDetailDTO[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GUEST_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && item.session && typeof item.session.id === 'string')
      .map((item) => ({
        session: item.session,
        segments: Array.isArray(item.segments) ? item.segments : [],
        artifacts: item.artifacts && typeof item.artifacts === 'object' ? item.artifacts : {},
      }))
      .sort(
        (a, b) =>
          new Date(b.session.updatedAt).getTime() - new Date(a.session.updatedAt).getTime()
      );
  } catch {
    return [];
  }
}

export function saveGuestSessionDetails(details: SessionDetailDTO[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_SESSIONS_STORAGE_KEY, JSON.stringify(details));
  } catch {
    // ignore storage quota errors gracefully
  }
}

export function listGuestSessions(): SessionDTO[] {
  return loadGuestSessionDetails().map((d) => d.session);
}

export function getGuestSessionDetail(sessionId: string): SessionDetailDTO | null {
  return loadGuestSessionDetails().find((d) => d.session.id === sessionId) || null;
}

export function createGuestSession(input: {
  title: string;
  sourceType?: InputSourceType;
  sttEngine?: 'groq-whisper';
}): SessionDetailDTO {
  const now = new Date().toISOString();
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `guest-${crypto.randomUUID()}`
      : `guest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const detail: SessionDetailDTO = {
    session: {
      id,
      title: input.title.trim() || 'Untitled Meeting Session',
      sourceType: input.sourceType || 'live',
      status: 'idle',
      participants: [],
      speakerMap: {},
      selectedOutputs: {
        mom: true,
        timeline: true,
        videoSummary: false,
        custom: false,
      },
      provider: 'groq',
      customPrompt: '',
      customPreset: 'executive-brief',
      transcriptionEngine: '',
      sttEngine: input.sttEngine || 'groq-whisper',
      notes: '',
      createdAt: now,
      updatedAt: now,
    },
    segments: [],
    artifacts: {},
  };

  const existing = loadGuestSessionDetails();
  saveGuestSessionDetails([detail, ...existing]);
  return detail;
}

export function upsertGuestSessionDetail(detail: SessionDetailDTO): SessionDetailDTO {
  const now = new Date().toISOString();
  const next: SessionDetailDTO = {
    ...detail,
    session: {
      ...detail.session,
      updatedAt: now,
    },
  };
  const existing = loadGuestSessionDetails().filter((d) => d.session.id !== next.session.id);
  saveGuestSessionDetails([next, ...existing]);
  return next;
}

export function deleteGuestSession(sessionId: string): SessionDTO[] {
  const remaining = loadGuestSessionDetails().filter((d) => d.session.id !== sessionId);
  saveGuestSessionDetails(remaining);
  return remaining.map((d) => d.session);
}

export function loadGuestTemplates(): CustomTemplateDTO[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GUEST_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item) => item && typeof item.id === 'string' && typeof item.name === 'string'
      )
      .sort(
        (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
      );
  } catch {
    return [];
  }
}

export function saveGuestTemplates(templates: CustomTemplateDTO[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(GUEST_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
    return true;
  } catch {
    // If binary base64 exceeded storage quota, strip guestBinaryBase64 and retry text blueprint
    try {
      const stripped = templates.map(({ guestBinaryBase64: _bin, ...rest }) => ({
        ...rest,
        hasStyledBinary: false,
      }));
      window.localStorage.setItem(GUEST_TEMPLATES_STORAGE_KEY, JSON.stringify(stripped));
      return true;
    } catch {
      return false;
    }
  }
}
