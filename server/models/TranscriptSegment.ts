import mongoose, { Schema, Document } from 'mongoose';

export interface ITranscriptSegmentDocument extends Document {
  segmentId: string;
  sessionId: string;
  speakerId: string;
  start: number;
  end: number;
  text: string;
  isFinal: boolean;
  confidence?: number;
  orderIndex: number;
  createdAt: Date;
  updatedAt: Date;
}

const TranscriptSegmentSchema = new Schema<ITranscriptSegmentDocument>(
  {
    segmentId: { type: String, required: true, unique: true, index: true },
    sessionId: { type: String, required: true, index: true },
    speakerId: { type: String, required: true, default: 'SPEAKER_00' },
    start: { type: Number, required: true, min: 0 },
    end: { type: Number, required: true, min: 0 },
    text: { type: String, required: true },
    isFinal: { type: Boolean, default: true },
    confidence: { type: Number, default: 1.0 },
    orderIndex: { type: Number, required: true, default: 0 },
  },
  { timestamps: true }
);

TranscriptSegmentSchema.index({ sessionId: 1, orderIndex: 1, start: 1 });

export const TranscriptSegmentModel =
  mongoose.models.TranscriptSegment ||
  mongoose.model<ITranscriptSegmentDocument>('TranscriptSegment', TranscriptSegmentSchema);
