import mongoose, { Schema, Document } from 'mongoose';

export interface IGeneratedArtifactDocument extends Document {
  artifactId: string;
  sessionId: string;
  type: 'mom' | 'timeline' | 'videoSummary' | 'custom';
  providerUsed: 'openrouter';
  content: Schema.Types.Mixed;
  createdAt: Date;
  updatedAt: Date;
}

const GeneratedArtifactSchema = new Schema<IGeneratedArtifactDocument>(
  {
    artifactId: { type: String, required: true, unique: true, index: true },
    sessionId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: ['mom', 'timeline', 'videoSummary', 'custom'],
      required: true,
    },
    providerUsed: {
      type: String,
      enum: ['openrouter'],
      default: 'openrouter',
    },
    content: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);

GeneratedArtifactSchema.index({ sessionId: 1, type: 1 }, { unique: true });

export const GeneratedArtifactModel =
  mongoose.models.GeneratedArtifact ||
  mongoose.model<IGeneratedArtifactDocument>('GeneratedArtifact', GeneratedArtifactSchema);
