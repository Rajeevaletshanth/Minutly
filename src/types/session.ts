export type InputSourceType = 'live' | 'upload' | 'manual';

export type SessionStatus = 'idle' | 'capturing' | 'transcribing' | 'ready' | 'error';

export type LlmProvider = 'groq';

export type SttEngineId = 'groq-whisper';
// Hugging Face ZeroGPU STT engines disabled (kept for reference):
//   | 'hf-faster-whisper-turbo'
//   | 'hf-faster-whisper-small'
//   | 'hf-faster-whisper-base';

// export const DEFAULT_HF_SPACE_URL = 'https://alexy1511-minutly-live-stt.hf.space';

export type ArtifactType = 'mom' | 'timeline' | 'videoSummary' | 'custom';

export interface SelectedOutputs {
  mom: boolean;
  timeline: boolean;
  videoSummary: boolean;
  custom: boolean;
}

export interface MediaMeta {
  filename?: string;
  mimeType?: string;
  durationSec?: number;
  sizeBytes?: number;
}

export interface TranscriptSegmentDTO {
  id: string;
  sessionId: string;
  speakerId: string;
  start: number;
  end: number;
  text: string;
  isFinal: boolean;
  confidence?: number;
  orderIndex: number;
}

export interface ActionItem {
  id: string;
  owner: string;
  task: string;
  deadline: string;
  status?: 'open' | 'done';
}

export interface MomArtifactContent {
  executiveSummary: string;
  keyDiscussionPoints: string[];
  decisionsMade: string[];
  actionItems: ActionItem[];
  openQuestions: string[];
}

export interface TimelineEntry {
  id: string;
  timestampSec: number;
  timestampFormatted: string;
  topic: string;
  summary: string;
  speaker?: string;
}

export interface VideoChapter {
  id: string;
  timestampSec: number;
  timestampFormatted: string;
  title: string;
  summary: string;
}

export interface VideoSummaryContent {
  overview: string;
  chapters: VideoChapter[];
  keyTakeaways: string[];
}

export interface TemplateFilledField {
  slotId: string;
  label: string;
  kind: 'paragraph' | 'cell' | 'formField';
  value: string;
  originalText?: string;
}

export interface CustomArtifactContent {
  preset: string;
  prompt: string;
  markdown: string;
  templateId?: string;
  sourceFormat?: TemplateSourceFormat;
  originalFileName?: string;
  hasStyledOutput?: boolean;
  filledFields?: TemplateFilledField[];
  tableAppends?: Record<string, string[][]>;
}

export interface GeneratedArtifactDTO {
  id: string;
  sessionId: string;
  type: ArtifactType;
  providerUsed: LlmProvider;
  content:
    | MomArtifactContent
    | { entries: TimelineEntry[] }
    | VideoSummaryContent
    | CustomArtifactContent;
  updatedAt: string;
}

export interface SessionDTO {
  id: string;
  userId?: string;
  title: string;
  sourceType: InputSourceType;
  status: SessionStatus;
  participants: string[];
  speakerMap: Record<string, string>;
  selectedOutputs: SelectedOutputs;
  provider: LlmProvider;
  customPrompt?: string;
  customPreset?: string;
  mediaMeta?: MediaMeta;
  transcriptionEngine?: string;
  sttEngine?: SttEngineId;
  // hfSpaceUrl?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionDetailDTO {
  session: SessionDTO;
  segments: TranscriptSegmentDTO[];
  artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>;
}

export interface SystemCapabilities {
  groqConfigured: boolean;
  sttModel: string;
  // defaultHfSpaceUrl?: string;
  // hfTokenConfigured?: boolean;
  summaryModel: string;
  complexModel: string;
  llmModel: string;
  ffmpegAvailable: boolean;
  mongoConnected: boolean;
  googleOAuthConfigured?: boolean;
}

export type TemplateSourceFormat = 'custom' | 'pdf' | 'docx' | 'xlsx' | 'txt';

export interface CustomTemplateDTO {
  id: string;
  userId?: string;
  name: string;
  prompt: string;
  templateContent: string;
  sourceFormat: TemplateSourceFormat;
  originalFileName?: string;
  originalMimeType?: string;
  hasStyledBinary?: boolean;
  guestBinaryBase64?: string;
  createdAt: string;
  updatedAt: string;
}

export type AuthProviderType = 'email' | 'google' | 'both';

export interface AuthUserDTO {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  authProvider: AuthProviderType;
  createdAt: string;
  lastLoginAt: string;
}

export type GroqModelRole = 'complex' | 'summary' | 'stt';

export interface GroqRateLimitWindow {
  limitRequests?: number;
  remainingRequests?: number;
  resetRequests?: string;
  limitTokens?: number;
  remainingTokens?: number;
  resetTokens?: string;
  limitAudioSeconds?: number;
  remainingAudioSeconds?: number;
  resetAudioSeconds?: string;
}

export interface GroqModelUsageDTO {
  role: GroqModelRole;
  label: string;
  modelId: string;
  requestsCount: number;
  successCount: number;
  errorCount: number;
  rateLimitCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  audioSeconds: number;
  audioBytes: number;
  lastUsedAt?: string;
  rateLimit: GroqRateLimitWindow;
}

export interface GroqUsageSummaryDTO {
  groqConfigured: boolean;
  storage: 'mongodb' | 'local';
  models: GroqModelUsageDTO[];
  updatedAt: string;
}


