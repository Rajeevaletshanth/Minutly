import mongoose, { Schema, Document } from 'mongoose';

export interface ICustomTemplateDocument extends Document {
  templateId: string;
  userId?: string;
  name: string;
  prompt: string;
  templateContent: string;
  sourceFormat: 'custom' | 'pdf' | 'docx' | 'xlsx' | 'txt';
  originalFileName?: string;
  originalMimeType?: string;
  originalFileBase64?: string;
  hasStyledBinary?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const CustomTemplateSchema = new Schema<ICustomTemplateDocument>(
  {
    templateId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, index: true, default: '' },
    name: { type: String, required: true, trim: true, maxlength: 140 },
    prompt: { type: String, default: '', maxlength: 8000 },
    templateContent: { type: String, default: '', maxlength: 40000 },
    sourceFormat: {
      type: String,
      enum: ['custom', 'pdf', 'docx', 'xlsx', 'txt'],
      default: 'custom',
    },
    originalFileName: { type: String, default: '', maxlength: 260 },
    originalMimeType: { type: String, default: '', maxlength: 180 },
    originalFileBase64: { type: String, default: '' },
    hasStyledBinary: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'custom_templates' }
);

export const CustomTemplateModel =
  mongoose.models.CustomTemplate ||
  mongoose.model<ICustomTemplateDocument>('CustomTemplate', CustomTemplateSchema);
