import mongoose, { Schema, Document } from 'mongoose';

export interface IAuthSessionDocument extends Document {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
  userAgent?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AuthSessionSchema = new Schema<IAuthSessionDocument>(
  {
    tokenHash: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true, index: true },
    userAgent: { type: String, default: '' },
  },
  { timestamps: true, collection: 'auth_sessions' }
);

export const AuthSessionModel =
  mongoose.models.AuthSession ||
  mongoose.model<IAuthSessionDocument>('AuthSession', AuthSessionSchema);
