import mongoose, { Schema, Document } from 'mongoose';

export interface ISessionDocument extends Document {
  sessionId: string;
  userId?: string;
  title: string;
  sourceType: 'live' | 'upload' | 'manual';
  status: 'idle' | 'capturing' | 'transcribing' | 'ready' | 'error';
  participants: string[];
  speakerMap: Map<string, string>;
  selectedOutputs: {
    mom: boolean;
    timeline: boolean;
    videoSummary: boolean;
    custom: boolean;
  };
  provider: 'groq';
  customPrompt?: string;
  customPreset?: string;
  mediaMeta?: {
    filename?: string;
    mimeType?: string;
    durationSec?: number;
    sizeBytes?: number;
  };
  transcriptionEngine?: string;
  sttEngine?: 'groq-whisper';
  // Disabled Hugging Face STT variants (kept for reference):
  //   | 'hf-faster-whisper-turbo'
  //   | 'hf-faster-whisper-small'
  //   | 'hf-faster-whisper-base';
  // hfSpaceUrl?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const SessionSchema = new Schema<ISessionDocument>(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, index: true, default: '' },
    title: { type: String, required: true, trim: true, default: 'Untitled Session' },
    sourceType: {
      type: String,
      enum: ['live', 'upload', 'manual'],
      required: true,
      default: 'live',
    },
    status: {
      type: String,
      enum: ['idle', 'capturing', 'transcribing', 'ready', 'error'],
      default: 'idle',
    },
    participants: { type: [String], default: [] },
    speakerMap: { type: Map, of: String, default: {} },
    selectedOutputs: {
      mom: { type: Boolean, default: true },
      timeline: { type: Boolean, default: true },
      videoSummary: { type: Boolean, default: false },
      custom: { type: Boolean, default: false },
    },
    provider: {
      type: String,
      default: 'groq',
    },
    customPrompt: { type: String, default: '' },
    customPreset: { type: String, default: 'executive-brief' },
    mediaMeta: {
      filename: String,
      mimeType: String,
      durationSec: Number,
      sizeBytes: Number,
    },
    transcriptionEngine: { type: String, default: '' },
    sttEngine: {
      type: String,
      enum: ['groq-whisper'],
      default: 'groq-whisper',
    },
    // hfSpaceUrl: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  { timestamps: true, collection: 'sessions' }
);

export const SessionModel =
  mongoose.models.Session || mongoose.model<ISessionDocument>('Session', SessionSchema);
