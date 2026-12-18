import mongoose, { Schema, Document } from 'mongoose';

export interface IUserDocument extends Document {
  userId: string;
  email: string;
  name: string;
  avatarUrl?: string;
  authProvider: 'email' | 'google' | 'both';
  googleSub?: string;
  passwordHash?: string;
  lastLoginAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUserDocument>(
  {
    userId: { type: String, required: true, unique: true, index: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    avatarUrl: { type: String, default: '' },
    authProvider: {
      type: String,
      enum: ['email', 'google', 'both'],
      required: true,
      default: 'email',
    },
    googleSub: { type: String, index: true, sparse: true },
    passwordHash: { type: String, default: '' },
    lastLoginAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true, collection: 'users' }
);

export const UserModel =
  mongoose.models.User || mongoose.model<IUserDocument>('User', UserSchema);
