import mongoose, { Schema } from 'mongoose';

const NewsletterSchema = new Schema(
  {
    subscriberId: { type: String, required: true, unique: true, index: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    source: { type: String, default: 'footer' },
    subscribedAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    collection: 'newsletters',
  }
);

export const NewsletterModel =
  mongoose.models.Newsletter || mongoose.model('Newsletter', NewsletterSchema);
