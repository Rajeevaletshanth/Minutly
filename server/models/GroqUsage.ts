import mongoose, { Schema, Document } from 'mongoose';

export interface IGroqUsageDocument extends Document {
  role: 'complex' | 'summary' | 'stt';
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
  lastUsedAt?: Date;
  rateLimit: {
    limitRequests?: number;
    remainingRequests?: number;
    resetRequests?: string;
    limitTokens?: number;
    remainingTokens?: number;
    resetTokens?: string;
    limitAudioSeconds?: number;
    remainingAudioSeconds?: number;
    resetAudioSeconds?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const GroqUsageSchema = new Schema<IGroqUsageDocument>(
  {
    role: {
      type: String,
      enum: ['complex', 'summary', 'stt'],
      required: true,
      unique: true,
      index: true,
    },
    label: { type: String, required: true },
    modelId: { type: String, required: true },
    requestsCount: { type: Number, default: 0 },
    successCount: { type: Number, default: 0 },
    errorCount: { type: Number, default: 0 },
    rateLimitCount: { type: Number, default: 0 },
    promptTokens: { type: Number, default: 0 },
    completionTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    audioSeconds: { type: Number, default: 0 },
    audioBytes: { type: Number, default: 0 },
    lastUsedAt: { type: Date },
    rateLimit: {
      limitRequests: Number,
      remainingRequests: Number,
      resetRequests: String,
      limitTokens: Number,
      remainingTokens: Number,
      resetTokens: String,
      limitAudioSeconds: Number,
      remainingAudioSeconds: Number,
      resetAudioSeconds: String,
    },
  },
  { timestamps: true, collection: 'groq_usage' }
);

export const GroqUsageModel =
  mongoose.models.GroqUsage ||
  mongoose.model<IGroqUsageDocument>('GroqUsage', GroqUsageSchema);
