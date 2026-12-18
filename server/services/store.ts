import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { SessionModel } from '../models/Session.ts';
import { TranscriptSegmentModel } from '../models/TranscriptSegment.ts';
import { GeneratedArtifactModel } from '../models/GeneratedArtifact.ts';
import { NewsletterModel } from '../models/Newsletter.ts';
import { CustomTemplateModel } from '../models/CustomTemplate.ts';
import { UserModel } from '../models/User.ts';
import { AuthSessionModel } from '../models/AuthSession.ts';
import { GroqUsageModel } from '../models/GroqUsage.ts';
import {
  SESSION_TTL_MS,
  generateRawSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from './auth.ts';
import type {
  ArtifactType,
  AuthProviderType,
  AuthUserDTO,
  CustomTemplateDTO,
  GeneratedArtifactDTO,
  GroqModelRole,
  GroqModelUsageDTO,
  GroqRateLimitWindow,
  LlmProvider,
  SessionDetailDTO,
  SessionDTO,
  TemplateSourceFormat,
  TranscriptSegmentDTO,
} from '../../src/types/session.ts';

export interface NewsletterSubscriberDTO {
  id: string;
  email: string;
  source: string;
  subscribedAt: string;
}

interface StoredUserRecord extends AuthUserDTO {
  googleSub?: string;
  passwordHash?: string;
}

interface StoredAuthSessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: string;
  userAgent?: string;
  createdAt: string;
}

interface LocalDatabase {
  sessions: SessionDTO[];
  segments: TranscriptSegmentDTO[];
  artifacts: GeneratedArtifactDTO[];
  newsletters: NewsletterSubscriberDTO[];
  customTemplates: CustomTemplateDTO[];
  users: StoredUserRecord[];
  authSessions: StoredAuthSessionRecord[];
  groqUsage: GroqModelUsageDTO[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'sessions.json');

let mongoConnected = false;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function createStarterSeed(): LocalDatabase {
  return {
    sessions: [],
    segments: [],
    artifacts: [],
    newsletters: [],
    customTemplates: [],
    users: [],
    authSessions: [],
    groqUsage: [],
  };
}

function readLocalDb(): LocalDatabase {
  ensureDataDir();
  if (!fs.existsSync(DATA_FILE)) {
    const seed = createStarterSeed();
    fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2), 'utf-8');
    return seed;
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<LocalDatabase>;
    return {
      sessions: parsed.sessions || [],
      segments: parsed.segments || [],
      artifacts: parsed.artifacts || [],
      newsletters: parsed.newsletters || [],
      customTemplates: parsed.customTemplates || [],
      users: parsed.users || [],
      authSessions: parsed.authSessions || [],
      groqUsage: parsed.groqUsage || [],
    };
  } catch {
    const seed = createStarterSeed();
    fs.writeFileSync(DATA_FILE, JSON.stringify(seed, null, 2), 'utf-8');
    return seed;
  }
}

function writeLocalDb(db: LocalDatabase): void {
  ensureDataDir();
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), 'utf-8');
}

export async function initDatabase(): Promise<boolean> {
  const uri = process.env.MONGODB_URI?.trim() || '';
  if (!uri || uri.includes('<username>') || uri.includes('<cluster-host>')) {
    mongoConnected = false;
    readLocalDb();
    return false;
  }
  try {
    await mongoose.connect(uri, {
      dbName: 'minutely',
      serverSelectionTimeoutMS: 4000,
    });
    mongoConnected = true;
    return true;
  } catch (err) {
    console.warn('[Store] MongoDB unreachable, falling back to local JSON store:', (err as Error).message);
    mongoConnected = false;
    readLocalDb();
    return false;
  }
}

export function isMongoConnected(): boolean {
  return mongoConnected;
}

function docToSessionDTO(doc: any): SessionDTO {
  const speakerMap: Record<string, string> = {};
  if (doc.speakerMap instanceof Map) {
    for (const [k, v] of doc.speakerMap.entries()) {
      speakerMap[k] = v;
    }
  } else if (doc.speakerMap && typeof doc.speakerMap === 'object') {
    Object.assign(speakerMap, doc.speakerMap);
  }
  return {
    id: doc.sessionId,
    userId: doc.userId || undefined,
    title: doc.title,
    sourceType: doc.sourceType,
    status: doc.status,
    participants: doc.participants || [],
    speakerMap,
    selectedOutputs: doc.selectedOutputs || {
      mom: true,
      timeline: true,
      videoSummary: false,
      custom: false,
    },
    provider: 'groq',
    customPrompt: doc.customPrompt || '',
    customPreset: doc.customPreset || 'executive-brief',
    mediaMeta: doc.mediaMeta,
    transcriptionEngine: doc.transcriptionEngine || '',
    sttEngine: 'groq-whisper',
    // hfSpaceUrl: doc.hfSpaceUrl || '',
    notes: doc.notes || '',
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(doc.updatedAt).toISOString(),
  };
}

export async function listSessions(userId?: string): Promise<SessionDTO[]> {
  if (!userId) return [];
  if (mongoConnected) {
    const docs = await SessionModel.find({ userId }).sort({ updatedAt: -1 }).lean();
    return docs.map(docToSessionDTO);
  }
  const db = readLocalDb();
  return [...db.sessions]
    .filter((s) => s.userId === userId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function getSessionDetail(sessionId: string): Promise<SessionDetailDTO | null> {
  if (mongoConnected) {
    const sessionDoc = await SessionModel.findOne({ sessionId }).lean();
    if (!sessionDoc) return null;
    const segDocs = await TranscriptSegmentModel.find({ sessionId })
      .sort({ orderIndex: 1, start: 1 })
      .lean();
    const artDocs = await GeneratedArtifactModel.find({ sessionId }).lean();
    const artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>> = {};
    for (const art of artDocs) {
      artifacts[art.type as ArtifactType] = {
        id: art.artifactId,
        sessionId: art.sessionId,
        type: art.type as ArtifactType,
        providerUsed: 'groq',
        content: art.content as any,
        updatedAt: new Date(art.updatedAt).toISOString(),
      };
    }
    return {
      session: docToSessionDTO(sessionDoc),
      segments: segDocs.map((s) => ({
        id: s.segmentId,
        sessionId: s.sessionId,
        speakerId: s.speakerId,
        start: s.start,
        end: s.end,
        text: s.text,
        isFinal: s.isFinal,
        confidence: s.confidence,
        orderIndex: s.orderIndex,
      })),
      artifacts,
    };
  }

  const db = readLocalDb();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return null;
  const segments = db.segments
    .filter((s) => s.sessionId === sessionId)
    .sort((a, b) => a.orderIndex - b.orderIndex || a.start - b.start);
  const artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>> = {};
  for (const art of db.artifacts.filter((a) => a.sessionId === sessionId)) {
    artifacts[art.type] = art;
  }
  return { session, segments, artifacts };
}

export async function createSession(
  input: Partial<SessionDTO> & { title?: string }
): Promise<SessionDTO> {
  const now = new Date().toISOString();
  const session: SessionDTO = {
    id: input.id || uuidv4(),
    userId: input.userId || undefined,
    title: input.title?.trim() || 'Untitled Meeting Session',
    sourceType: input.sourceType || 'live',
    status: input.status || 'idle',
    participants: input.participants || [],
    speakerMap: input.speakerMap || {},
    selectedOutputs: input.selectedOutputs || {
      mom: true,
      timeline: true,
      videoSummary: false,
      custom: false,
    },
    provider: 'groq',
    customPrompt: input.customPrompt || '',
    customPreset: input.customPreset || 'executive-brief',
    mediaMeta: input.mediaMeta,
    transcriptionEngine: input.transcriptionEngine || '',
    sttEngine: 'groq-whisper',
    // hfSpaceUrl: input.hfSpaceUrl || '',
    notes: input.notes || '',
    createdAt: now,
    updatedAt: now,
  };

  if (mongoConnected) {
    await SessionModel.create({
      sessionId: session.id,
      ...session,
    });
    return session;
  }

  const db = readLocalDb();
  db.sessions.unshift(session);
  writeLocalDb(db);
  return session;
}

export async function updateSession(
  sessionId: string,
  patch: Partial<SessionDTO>
): Promise<SessionDTO | null> {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...safePatch } = patch;
  const now = new Date().toISOString();
  if (mongoConnected) {
    const updated = await SessionModel.findOneAndUpdate(
      { sessionId },
      { ...safePatch, updatedAt: new Date() },
      { new: true }
    ).lean();
    return updated ? docToSessionDTO(updated) : null;
  }

  const db = readLocalDb();
  const idx = db.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return null;
  db.sessions[idx] = {
    ...db.sessions[idx],
    ...safePatch,
    id: sessionId,
    updatedAt: now,
  };
  writeLocalDb(db);
  return db.sessions[idx];
}

export async function deleteSession(sessionId: string): Promise<boolean> {
  if (mongoConnected) {
    const res = await SessionModel.deleteOne({ sessionId });
    await TranscriptSegmentModel.deleteMany({ sessionId });
    await GeneratedArtifactModel.deleteMany({ sessionId });
    return res.deletedCount > 0;
  }

  const db = readLocalDb();
  const prevLen = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.id !== sessionId);
  db.segments = db.segments.filter((s) => s.sessionId !== sessionId);
  db.artifacts = db.artifacts.filter((a) => a.sessionId !== sessionId);
  writeLocalDb(db);
  return db.sessions.length < prevLen;
}

export async function upsertSegment(segment: TranscriptSegmentDTO): Promise<TranscriptSegmentDTO> {
  if (mongoConnected) {
    await TranscriptSegmentModel.findOneAndUpdate(
      { segmentId: segment.id },
      {
        segmentId: segment.id,
        sessionId: segment.sessionId,
        speakerId: segment.speakerId,
        start: segment.start,
        end: segment.end,
        text: segment.text,
        isFinal: segment.isFinal,
        confidence: segment.confidence,
        orderIndex: segment.orderIndex,
      },
      { upsert: true, new: true }
    );
    await SessionModel.updateOne({ sessionId: segment.sessionId }, { updatedAt: new Date() });
    return segment;
  }

  const db = readLocalDb();
  const idx = db.segments.findIndex((s) => s.id === segment.id);
  if (idx === -1) {
    db.segments.push(segment);
  } else {
    db.segments[idx] = segment;
  }
  const sIdx = db.sessions.findIndex((s) => s.id === segment.sessionId);
  if (sIdx !== -1) {
    db.sessions[sIdx].updatedAt = new Date().toISOString();
  }
  writeLocalDb(db);
  return segment;
}

export async function replaceSessionSegments(
  sessionId: string,
  segments: Omit<TranscriptSegmentDTO, 'sessionId'>[]
): Promise<TranscriptSegmentDTO[]> {
  const normalized: TranscriptSegmentDTO[] = segments.map((s, idx) => ({
    ...s,
    id: s.id || uuidv4(),
    sessionId,
    orderIndex: typeof s.orderIndex === 'number' ? s.orderIndex : idx,
  }));

  if (mongoConnected) {
    await TranscriptSegmentModel.deleteMany({ sessionId });
    if (normalized.length > 0) {
      await TranscriptSegmentModel.insertMany(
        normalized.map((s) => ({
          segmentId: s.id,
          sessionId: s.sessionId,
          speakerId: s.speakerId,
          start: s.start,
          end: s.end,
          text: s.text,
          isFinal: s.isFinal,
          confidence: s.confidence,
          orderIndex: s.orderIndex,
        }))
      );
    }
    await SessionModel.updateOne({ sessionId }, { updatedAt: new Date() });
    return normalized;
  }

  const db = readLocalDb();
  db.segments = db.segments.filter((s) => s.sessionId !== sessionId).concat(normalized);
  const sIdx = db.sessions.findIndex((s) => s.id === sessionId);
  if (sIdx !== -1) {
    db.sessions[sIdx].updatedAt = new Date().toISOString();
  }
  writeLocalDb(db);
  return normalized;
}

export async function updateSingleSegment(
  sessionId: string,
  segmentId: string,
  patch: Partial<TranscriptSegmentDTO>
): Promise<TranscriptSegmentDTO | null> {
  if (mongoConnected) {
    const updated = await TranscriptSegmentModel.findOneAndUpdate(
      { sessionId, segmentId },
      patch,
      { new: true }
    ).lean();
    if (!updated) return null;
    await SessionModel.updateOne({ sessionId }, { updatedAt: new Date() });
    return {
      id: updated.segmentId,
      sessionId: updated.sessionId,
      speakerId: updated.speakerId,
      start: updated.start,
      end: updated.end,
      text: updated.text,
      isFinal: updated.isFinal,
      confidence: updated.confidence,
      orderIndex: updated.orderIndex,
    };
  }

  const db = readLocalDb();
  const idx = db.segments.findIndex((s) => s.sessionId === sessionId && s.id === segmentId);
  if (idx === -1) return null;
  db.segments[idx] = { ...db.segments[idx], ...patch, id: segmentId, sessionId };
  const sIdx = db.sessions.findIndex((s) => s.id === sessionId);
  if (sIdx !== -1) {
    db.sessions[sIdx].updatedAt = new Date().toISOString();
  }
  writeLocalDb(db);
  return db.segments[idx];
}

export async function deleteSingleSegment(
  sessionId: string,
  segmentId: string
): Promise<boolean> {
  if (mongoConnected) {
    const res = await TranscriptSegmentModel.deleteOne({ sessionId, segmentId });
    if (res.deletedCount > 0) {
      await SessionModel.updateOne({ sessionId }, { updatedAt: new Date() });
      return true;
    }
    return false;
  }

  const db = readLocalDb();
  const prevLen = db.segments.length;
  db.segments = db.segments.filter(
    (s) => !(s.sessionId === sessionId && s.id === segmentId)
  );
  if (db.segments.length < prevLen) {
    const sIdx = db.sessions.findIndex((s) => s.id === sessionId);
    if (sIdx !== -1) {
      db.sessions[sIdx].updatedAt = new Date().toISOString();
    }
    writeLocalDb(db);
    return true;
  }
  return false;
}

export async function clearSessionSegments(sessionId: string): Promise<number> {
  if (mongoConnected) {
    const res = await TranscriptSegmentModel.deleteMany({ sessionId });
    await SessionModel.updateOne({ sessionId }, { updatedAt: new Date() });
    return res.deletedCount || 0;
  }

  const db = readLocalDb();
  const prevLen = db.segments.length;
  db.segments = db.segments.filter((s) => s.sessionId !== sessionId);
  const removed = prevLen - db.segments.length;
  if (removed > 0) {
    const sIdx = db.sessions.findIndex((s) => s.id === sessionId);
    if (sIdx !== -1) {
      db.sessions[sIdx].updatedAt = new Date().toISOString();
    }
    writeLocalDb(db);
  }
  return removed;
}

export async function saveArtifact(
  sessionId: string,
  type: ArtifactType,
  providerUsed: LlmProvider,
  content: GeneratedArtifactDTO['content']
): Promise<GeneratedArtifactDTO> {
  const now = new Date().toISOString();
  const artifact: GeneratedArtifactDTO = {
    id: `${sessionId}-art-${type}`,
    sessionId,
    type,
    providerUsed,
    content,
    updatedAt: now,
  };

  if (mongoConnected) {
    await GeneratedArtifactModel.findOneAndUpdate(
      { sessionId, type },
      {
        artifactId: artifact.id,
        sessionId,
        type,
        providerUsed,
        content,
      },
      { upsert: true, new: true }
    );
    await SessionModel.updateOne({ sessionId }, { updatedAt: new Date() });
    return artifact;
  }

  const db = readLocalDb();
  const idx = db.artifacts.findIndex((a) => a.sessionId === sessionId && a.type === type);
  if (idx === -1) {
    db.artifacts.push(artifact);
  } else {
    db.artifacts[idx] = artifact;
  }
  const sIdx = db.sessions.findIndex((s) => s.id === sessionId);
  if (sIdx !== -1) {
    db.sessions[sIdx].updatedAt = now;
  }
  writeLocalDb(db);
  return artifact;
}

export async function subscribeNewsletter(
  rawEmail: string,
  source = 'footer'
): Promise<{ alreadySubscribed: boolean; subscriber: NewsletterSubscriberDTO }> {
  const email = rawEmail.trim().toLowerCase();
  const now = new Date();

  if (mongoConnected) {
    const minutelyDb = mongoose.connection.useDb('minutely');
    const MinutelyNewsletter =
      minutelyDb.models.Newsletter ||
      minutelyDb.model('Newsletter', NewsletterModel.schema, 'newsletters');

    const existing = await MinutelyNewsletter.findOne({ email }).lean();
    if (existing) {
      return {
        alreadySubscribed: true,
        subscriber: {
          id: existing.subscriberId,
          email: existing.email,
          source: existing.source || source,
          subscribedAt: new Date(existing.subscribedAt || existing.createdAt).toISOString(),
        },
      };
    }

    const subscriberId = uuidv4();
    await MinutelyNewsletter.create({
      subscriberId,
      email,
      source,
      subscribedAt: now,
    });

    return {
      alreadySubscribed: false,
      subscriber: {
        id: subscriberId,
        email,
        source,
        subscribedAt: now.toISOString(),
      },
    };
  }

  const db = readLocalDb();
  const existing = db.newsletters.find((n) => n.email === email);
  if (existing) {
    return { alreadySubscribed: true, subscriber: existing };
  }

  const subscriber: NewsletterSubscriberDTO = {
    id: uuidv4(),
    email,
    source,
    subscribedAt: now.toISOString(),
  };
  db.newsletters.unshift(subscriber);
  writeLocalDb(db);
  return { alreadySubscribed: false, subscriber };
}

const TEMPLATES_BIN_DIR = path.resolve(DATA_DIR, 'templates');
const STAGED_UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

function ensureTemplatesBinDir(): void {
  ensureDataDir();
  if (!fs.existsSync(TEMPLATES_BIN_DIR)) {
    fs.mkdirSync(TEMPLATES_BIN_DIR, { recursive: true });
  }
}

function resolveTemplateBinPath(templateId: string): string {
  const safeName = templateId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const resolved = path.resolve(TEMPLATES_BIN_DIR, `${safeName}.bin`);
  if (!resolved.startsWith(TEMPLATES_BIN_DIR + path.sep)) {
    throw new Error('Invalid template binary path.');
  }
  return resolved;
}

export function stageUploadedTemplateBinary(buffer: Buffer): string {
  if (!fs.existsSync(STAGED_UPLOADS_DIR)) {
    fs.mkdirSync(STAGED_UPLOADS_DIR, { recursive: true });
  }
  const key = uuidv4();
  const target = path.resolve(STAGED_UPLOADS_DIR, `tpl-stage-${key}.bin`);
  if (!target.startsWith(STAGED_UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid staged template path.');
  }
  fs.writeFileSync(target, buffer);
  return key;
}

export function consumeStagedTemplateBinary(stagedKey: string): Buffer | null {
  const clean = String(stagedKey || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(clean)) return null;
  const target = path.resolve(STAGED_UPLOADS_DIR, `tpl-stage-${clean}.bin`);
  if (!target.startsWith(STAGED_UPLOADS_DIR + path.sep) || !fs.existsSync(target)) {
    return null;
  }
  try {
    const buf = fs.readFileSync(target);
    fs.unlinkSync(target);
    return buf;
  } catch {
    return null;
  }
}

function docToCustomTemplateDTO(doc: any): CustomTemplateDTO {
  const validFormats: TemplateSourceFormat[] = ['custom', 'pdf', 'docx', 'xlsx', 'txt'];
  const sourceFormat: TemplateSourceFormat = validFormats.includes(doc.sourceFormat)
    ? doc.sourceFormat
    : 'custom';
  const hasBin = Boolean(doc.hasStyledBinary || doc.originalFileBase64);
  return {
    id: String(doc.templateId),
    userId: doc.userId ? String(doc.userId) : undefined,
    name: String(doc.name || 'Untitled Template'),
    prompt: String(doc.prompt || ''),
    templateContent: String(doc.templateContent || ''),
    sourceFormat,
    originalFileName: doc.originalFileName ? String(doc.originalFileName) : undefined,
    originalMimeType: doc.originalMimeType ? String(doc.originalMimeType) : undefined,
    hasStyledBinary: hasBin,
    createdAt: new Date(doc.createdAt || Date.now()).toISOString(),
    updatedAt: new Date(doc.updatedAt || Date.now()).toISOString(),
  };
}

export async function listCustomTemplates(userId: string): Promise<CustomTemplateDTO[]> {
  if (!userId) return [];
  if (mongoConnected) {
    const docs = await CustomTemplateModel.find({ userId }, { originalFileBase64: 0 })
      .sort({ updatedAt: -1 })
      .lean();
    return docs.map(docToCustomTemplateDTO);
  }
  const db = readLocalDb();
  return [...(db.customTemplates || [])]
    .filter((t) => t.userId === userId)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function getCustomTemplate(
  templateId: string,
  userId?: string
): Promise<CustomTemplateDTO | null> {
  const safeId = String(templateId || '').trim();
  if (!safeId || !userId) return null;
  if (mongoConnected) {
    const doc = await CustomTemplateModel.findOne(
      { templateId: safeId, userId },
      { originalFileBase64: 0 }
    ).lean();
    return doc ? docToCustomTemplateDTO(doc) : null;
  }
  const db = readLocalDb();
  return (db.customTemplates || []).find((t) => t.id === safeId && t.userId === userId) || null;
}

export async function getCustomTemplateBinary(
  templateId: string,
  userId?: string
): Promise<{
  template: CustomTemplateDTO;
  buffer: Buffer;
} | null> {
  const safeId = String(templateId || '').trim();
  if (!safeId || !userId) return null;

  if (mongoConnected) {
    const doc: any = await CustomTemplateModel.findOne({ templateId: safeId, userId }).lean();
    if (!doc) return null;
    const base64 = typeof doc.originalFileBase64 === 'string' ? doc.originalFileBase64 : '';
    if (!base64) return null;
    return {
      template: docToCustomTemplateDTO(doc),
      buffer: Buffer.from(base64, 'base64'),
    };
  }

  const db = readLocalDb();
  const tpl = (db.customTemplates || []).find((t) => t.id === safeId && t.userId === userId);
  if (!tpl) return null;
  const binPath = resolveTemplateBinPath(safeId);
  if (!fs.existsSync(binPath)) return null;
  return {
    template: tpl,
    buffer: fs.readFileSync(binPath),
  };
}

export async function upsertCustomTemplate(input: {
  id?: string;
  userId: string;
  name: string;
  prompt: string;
  templateContent: string;
  sourceFormat?: TemplateSourceFormat;
  originalFileName?: string;
  originalMimeType?: string;
  binaryBuffer?: Buffer | null;
}): Promise<CustomTemplateDTO> {
  if (!input.userId) {
    throw new Error('Authentication required to save templates to your account.');
  }
  const now = new Date().toISOString();
  const validFormats: TemplateSourceFormat[] = ['custom', 'pdf', 'docx', 'xlsx', 'txt'];
  const sourceFormat: TemplateSourceFormat = validFormats.includes(input.sourceFormat || 'custom')
    ? (input.sourceFormat as TemplateSourceFormat)
    : 'custom';

  const templateId =
    typeof input.id === 'string' && input.id.trim()
      ? input.id.trim().slice(0, 100)
      : `tpl-${uuidv4()}`;
  const cleanName = String(input.name || '').trim().slice(0, 140) || 'Custom Template';
  const cleanPrompt = String(input.prompt || '').trim().slice(0, 8000);
  const cleanContent = String(input.templateContent || '').slice(0, 40000);
  const cleanFileName = input.originalFileName
    ? String(input.originalFileName).trim().slice(0, 260)
    : undefined;
  const cleanMimeType = input.originalMimeType
    ? String(input.originalMimeType).trim().slice(0, 180)
    : undefined;

  if (mongoConnected) {
    const existingAny: any = await CustomTemplateModel.findOne(
      { templateId },
      { userId: 1 }
    ).lean();
    if (existingAny && existingAny.userId && existingAny.userId !== input.userId) {
      throw new Error('You do not have permission to modify this template.');
    }

    const updateDoc: Record<string, any> = {
      templateId,
      userId: input.userId,
      name: cleanName,
      prompt: cleanPrompt,
      templateContent: cleanContent,
      sourceFormat,
      originalFileName: cleanFileName || '',
    };
    if (cleanMimeType) {
      updateDoc.originalMimeType = cleanMimeType;
    }
    if (input.binaryBuffer && input.binaryBuffer.length > 0) {
      updateDoc.originalFileBase64 = input.binaryBuffer.toString('base64');
      updateDoc.hasStyledBinary = true;
    }
    const doc = await CustomTemplateModel.findOneAndUpdate(
      { templateId },
      updateDoc,
      { upsert: true, new: true, setDefaultsOnInsert: true, projection: { originalFileBase64: 0 } }
    ).lean();
    return docToCustomTemplateDTO(doc);
  }

  const db = readLocalDb();
  const list = db.customTemplates || [];
  const idx = list.findIndex((t) => t.id === templateId);
  const prev = idx !== -1 ? list[idx] : undefined;
  if (prev && prev.userId && prev.userId !== input.userId) {
    throw new Error('You do not have permission to modify this template.');
  }

  ensureTemplatesBinDir();
  const binPath = resolveTemplateBinPath(templateId);
  if (input.binaryBuffer && input.binaryBuffer.length > 0) {
    fs.writeFileSync(binPath, input.binaryBuffer);
  }
  const hasStyledBinary = fs.existsSync(binPath);

  const next: CustomTemplateDTO = {
    id: templateId,
    userId: input.userId,
    name: cleanName,
    prompt: cleanPrompt,
    templateContent: cleanContent,
    sourceFormat,
    originalFileName: cleanFileName ?? prev?.originalFileName,
    originalMimeType: cleanMimeType ?? prev?.originalMimeType,
    hasStyledBinary,
    createdAt: idx === -1 ? now : list[idx].createdAt,
    updatedAt: now,
  };
  if (idx === -1) {
    list.unshift(next);
  } else {
    list[idx] = next;
  }
  db.customTemplates = list;
  writeLocalDb(db);
  return next;
}

export async function deleteCustomTemplate(templateId: string, userId: string): Promise<boolean> {
  const safeId = String(templateId || '').trim();
  if (!safeId || !userId) return false;
  if (mongoConnected) {
    const res = await CustomTemplateModel.deleteOne({ templateId: safeId, userId });
    return (res.deletedCount || 0) > 0;
  }
  const db = readLocalDb();
  const prevLen = (db.customTemplates || []).length;
  db.customTemplates = (db.customTemplates || []).filter(
    (t) => !(t.id === safeId && t.userId === userId)
  );
  if (db.customTemplates.length < prevLen) {
    writeLocalDb(db);
    try {
      const binPath = resolveTemplateBinPath(safeId);
      if (fs.existsSync(binPath)) fs.unlinkSync(binPath);
    } catch {
      // ignore cleanup error
    }
    return true;
  }
  return false;
}

// ============================================================================
// User Accounts & Persistent Auth Sessions (MongoDB + Node Local Store)
// ============================================================================

function toPublicUserDTO(doc: any): AuthUserDTO {
  const validProviders: AuthProviderType[] = ['email', 'google', 'both'];
  const authProvider: AuthProviderType = validProviders.includes(doc.authProvider)
    ? doc.authProvider
    : 'email';
  return {
    id: String(doc.userId || doc.id),
    email: String(doc.email || '').toLowerCase(),
    name: String(doc.name || 'Minutly User'),
    avatarUrl: doc.avatarUrl ? String(doc.avatarUrl) : undefined,
    authProvider,
    createdAt: new Date(doc.createdAt || Date.now()).toISOString(),
    lastLoginAt: new Date(doc.lastLoginAt || doc.updatedAt || Date.now()).toISOString(),
  };
}

export async function registerEmailUser(input: {
  name: string;
  email: string;
  password: string;
}): Promise<AuthUserDTO> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim().slice(0, 120) || email.split('@')[0];
  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  if (mongoConnected) {
    const existing = await UserModel.findOne({ email }).lean();
    if (existing) {
      throw new Error('An account with this email address already exists. Please sign in.');
    }
    const userId = uuidv4();
    const created = await UserModel.create({
      userId,
      email,
      name,
      authProvider: 'email',
      passwordHash,
      lastLoginAt: now,
    });
    return toPublicUserDTO(created);
  }

  const db = readLocalDb();
  const existing = (db.users || []).find((u) => u.email === email);
  if (existing) {
    throw new Error('An account with this email address already exists. Please sign in.');
  }
  const userRecord: StoredUserRecord = {
    id: uuidv4(),
    email,
    name,
    authProvider: 'email',
    passwordHash,
    createdAt: now.toISOString(),
    lastLoginAt: now.toISOString(),
  };
  db.users = [userRecord, ...(db.users || [])];
  writeLocalDb(db);
  return toPublicUserDTO(userRecord);
}

export async function authenticateEmailUser(input: {
  email: string;
  password: string;
}): Promise<AuthUserDTO> {
  const email = input.email.trim().toLowerCase();
  const now = new Date();

  if (mongoConnected) {
    const doc: any = await UserModel.findOne({ email }).lean();
    if (!doc) {
      throw new Error('Invalid email or password.');
    }
    if (!doc.passwordHash) {
      throw new Error('This account uses Google Sign-In. Please click Continue with Google.');
    }
    const ok = await verifyPassword(input.password, String(doc.passwordHash));
    if (!ok) {
      throw new Error('Invalid email or password.');
    }
    const updated = await UserModel.findOneAndUpdate(
      { userId: doc.userId },
      { lastLoginAt: now },
      { new: true }
    ).lean();
    return toPublicUserDTO(updated || doc);
  }

  const db = readLocalDb();
  const idx = (db.users || []).findIndex((u) => u.email === email);
  if (idx === -1) {
    throw new Error('Invalid email or password.');
  }
  const user = db.users[idx];
  if (!user.passwordHash) {
    throw new Error('This account uses Google Sign-In. Please click Continue with Google.');
  }
  const ok = await verifyPassword(input.password, user.passwordHash);
  if (!ok) {
    throw new Error('Invalid email or password.');
  }
  db.users[idx] = { ...user, lastLoginAt: now.toISOString() };
  writeLocalDb(db);
  return toPublicUserDTO(db.users[idx]);
}

export async function upsertGoogleUser(profile: {
  googleSub: string;
  email: string;
  name: string;
  avatarUrl?: string;
}): Promise<AuthUserDTO> {
  const email = profile.email.trim().toLowerCase();
  const name = profile.name.trim().slice(0, 120) || email.split('@')[0];
  const avatarUrl = profile.avatarUrl?.trim() || '';
  const now = new Date();

  if (mongoConnected) {
    const bySub: any = await UserModel.findOne({ googleSub: profile.googleSub }).lean();
    const existing: any = bySub || (await UserModel.findOne({ email }).lean());
    if (existing) {
      const nextProvider: AuthProviderType =
        existing.passwordHash || existing.authProvider === 'both' ? 'both' : 'google';
      const updated = await UserModel.findOneAndUpdate(
        { userId: existing.userId },
        {
          googleSub: profile.googleSub,
          name: existing.name || name,
          avatarUrl: avatarUrl || existing.avatarUrl || '',
          authProvider: nextProvider,
          lastLoginAt: now,
        },
        { new: true }
      ).lean();
      return toPublicUserDTO(updated || existing);
    }

    const created = await UserModel.create({
      userId: uuidv4(),
      email,
      name,
      avatarUrl,
      googleSub: profile.googleSub,
      authProvider: 'google',
      lastLoginAt: now,
    });
    return toPublicUserDTO(created);
  }

  const db = readLocalDb();
  const users = db.users || [];
  const idx = users.findIndex(
    (u) => u.googleSub === profile.googleSub || u.email === email
  );
  if (idx !== -1) {
    const prev = users[idx];
    const nextProvider: AuthProviderType =
      prev.passwordHash || prev.authProvider === 'both' ? 'both' : 'google';
    users[idx] = {
      ...prev,
      googleSub: profile.googleSub,
      name: prev.name || name,
      avatarUrl: avatarUrl || prev.avatarUrl,
      authProvider: nextProvider,
      lastLoginAt: now.toISOString(),
    };
    db.users = users;
    writeLocalDb(db);
    return toPublicUserDTO(users[idx]);
  }

  const created: StoredUserRecord = {
    id: uuidv4(),
    email,
    name,
    avatarUrl: avatarUrl || undefined,
    googleSub: profile.googleSub,
    authProvider: 'google',
    createdAt: now.toISOString(),
    lastLoginAt: now.toISOString(),
  };
  db.users = [created, ...users];
  writeLocalDb(db);
  return toPublicUserDTO(created);
}

export async function createUserAuthSession(
  userId: string,
  userAgent = ''
): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = generateRawSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  if (mongoConnected) {
    await AuthSessionModel.deleteMany({ expiresAt: { $lte: new Date() } }).catch(() => {});
    await AuthSessionModel.create({
      tokenHash,
      userId,
      expiresAt,
      userAgent: userAgent.slice(0, 240),
    });
    return { rawToken, expiresAt };
  }

  const db = readLocalDb();
  const nowMs = Date.now();
  db.authSessions = (db.authSessions || [])
    .filter((s) => new Date(s.expiresAt).getTime() > nowMs)
    .slice(0, 500);
  db.authSessions.unshift({
    tokenHash,
    userId,
    expiresAt: expiresAt.toISOString(),
    userAgent: userAgent.slice(0, 240),
    createdAt: new Date().toISOString(),
  });
  writeLocalDb(db);
  return { rawToken, expiresAt };
}

export async function getAuthenticatedUserByToken(
  rawToken: string | undefined
): Promise<AuthUserDTO | null> {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 32) return null;
  const tokenHash = hashSessionToken(rawToken);

  if (mongoConnected) {
    const sess: any = await AuthSessionModel.findOne({ tokenHash }).lean();
    if (!sess) return null;
    if (new Date(sess.expiresAt).getTime() <= Date.now()) {
      await AuthSessionModel.deleteOne({ tokenHash }).catch(() => {});
      return null;
    }
    const user: any = await UserModel.findOne({ userId: sess.userId }).lean();
    return user ? toPublicUserDTO(user) : null;
  }

  const db = readLocalDb();
  const sess = (db.authSessions || []).find((s) => s.tokenHash === tokenHash);
  if (!sess) return null;
  if (new Date(sess.expiresAt).getTime() <= Date.now()) {
    db.authSessions = (db.authSessions || []).filter((s) => s.tokenHash !== tokenHash);
    writeLocalDb(db);
    return null;
  }
  const user = (db.users || []).find((u) => u.id === sess.userId);
  return user ? toPublicUserDTO(user) : null;
}

export async function getPublicUserById(userId: string): Promise<AuthUserDTO | null> {
  if (!userId) return null;
  if (mongoConnected) {
    const user: any = await UserModel.findOne({ userId }).lean();
    return user ? toPublicUserDTO(user) : null;
  }
  const db = readLocalDb();
  const user = (db.users || []).find((u) => u.id === userId);
  return user ? toPublicUserDTO(user) : null;
}

export async function deleteUserAuthSession(rawToken: string | undefined): Promise<void> {
  if (!rawToken || typeof rawToken !== 'string') return;
  const tokenHash = hashSessionToken(rawToken);

  if (mongoConnected) {
    await AuthSessionModel.deleteOne({ tokenHash }).catch(() => {});
    return;
  }

  const db = readLocalDb();
  const prevLen = (db.authSessions || []).length;
  db.authSessions = (db.authSessions || []).filter((s) => s.tokenHash !== tokenHash);
  if (db.authSessions.length !== prevLen) {
    writeLocalDb(db);
  }
}

// ============================================================================
// Groq Model Usage Tracking (Complex, Normal, STT)
// ============================================================================

const ROLE_LABELS: Record<GroqModelRole, string> = {
  complex: 'Complex Reasoning Model',
  summary: 'Normal / Summary Model',
  stt: 'Speech-to-Text (STT) Model',
};

function defaultUsageEntry(role: GroqModelRole, modelId: string): GroqModelUsageDTO {
  return {
    role,
    label: ROLE_LABELS[role],
    modelId,
    requestsCount: 0,
    successCount: 0,
    errorCount: 0,
    rateLimitCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    audioSeconds: 0,
    audioBytes: 0,
    rateLimit: {},
  };
}

export async function recordGroqModelUsage(input: {
  role: GroqModelRole;
  modelId: string;
  ok: boolean;
  isRateLimited?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  audioSeconds?: number;
  audioBytes?: number;
  rateLimit?: GroqRateLimitWindow;
}): Promise<void> {
  const now = new Date();
  const promptTokens = Math.max(0, Number(input.promptTokens || 0));
  const completionTokens = Math.max(0, Number(input.completionTokens || 0));
  const totalTokens = Math.max(0, Number(input.totalTokens || promptTokens + completionTokens));
  const audioSeconds = Math.max(0, Number(input.audioSeconds || 0));
  const audioBytes = Math.max(0, Number(input.audioBytes || 0));

  const cleanRateLimit: Record<string, unknown> = {};
  if (input.rateLimit) {
    for (const [k, v] of Object.entries(input.rateLimit)) {
      if (v !== undefined && v !== null && !Number.isNaN(v as number)) {
        cleanRateLimit[`rateLimit.${k}`] = v;
      }
    }
  }

  try {
    if (mongoConnected) {
      await GroqUsageModel.findOneAndUpdate(
        { role: input.role },
        {
          $set: {
            label: ROLE_LABELS[input.role],
            modelId: input.modelId,
            lastUsedAt: now,
            ...cleanRateLimit,
          },
          $inc: {
            requestsCount: 1,
            successCount: input.ok ? 1 : 0,
            errorCount: input.ok ? 0 : 1,
            rateLimitCount: input.isRateLimited ? 1 : 0,
            promptTokens,
            completionTokens,
            totalTokens,
            audioSeconds,
            audioBytes,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      return;
    }

    const db = readLocalDb();
    const list = db.groqUsage || [];
    const idx = list.findIndex((item) => item.role === input.role);
    const current =
      idx !== -1 ? list[idx] : defaultUsageEntry(input.role, input.modelId);
    const mergedRateLimit: GroqRateLimitWindow = {
      ...(current.rateLimit || {}),
    };
    if (input.rateLimit) {
      for (const [k, v] of Object.entries(input.rateLimit)) {
        if (v !== undefined && v !== null) {
          (mergedRateLimit as any)[k] = v;
        }
      }
    }

    const next: GroqModelUsageDTO = {
      ...current,
      label: ROLE_LABELS[input.role],
      modelId: input.modelId,
      requestsCount: current.requestsCount + 1,
      successCount: current.successCount + (input.ok ? 1 : 0),
      errorCount: current.errorCount + (input.ok ? 0 : 1),
      rateLimitCount: current.rateLimitCount + (input.isRateLimited ? 1 : 0),
      promptTokens: current.promptTokens + promptTokens,
      completionTokens: current.completionTokens + completionTokens,
      totalTokens: current.totalTokens + totalTokens,
      audioSeconds: Number((current.audioSeconds + audioSeconds).toFixed(2)),
      audioBytes: current.audioBytes + audioBytes,
      lastUsedAt: now.toISOString(),
      rateLimit: mergedRateLimit,
    };

    if (idx === -1) list.push(next);
    else list[idx] = next;
    db.groqUsage = list;
    writeLocalDb(db);
  } catch (err) {
    console.warn('[Usage] Failed to record Groq usage:', (err as Error).message);
  }
}

export async function listGroqModelUsage(activeModels: {
  complex: string;
  summary: string;
  stt: string;
}): Promise<GroqModelUsageDTO[]> {
  const roles: GroqModelRole[] = ['complex', 'summary', 'stt'];
  let storedMap = new Map<GroqModelRole, GroqModelUsageDTO>();

  if (mongoConnected) {
    const docs: any[] = await GroqUsageModel.find().lean();
    for (const d of docs) {
      if (roles.includes(d.role)) {
        storedMap.set(d.role, {
          role: d.role,
          label: d.label || ROLE_LABELS[d.role as GroqModelRole],
          modelId: activeModels[d.role as GroqModelRole] || d.modelId,
          requestsCount: Number(d.requestsCount || 0),
          successCount: Number(d.successCount || 0),
          errorCount: Number(d.errorCount || 0),
          rateLimitCount: Number(d.rateLimitCount || 0),
          promptTokens: Number(d.promptTokens || 0),
          completionTokens: Number(d.completionTokens || 0),
          totalTokens: Number(d.totalTokens || 0),
          audioSeconds: Number(d.audioSeconds || 0),
          audioBytes: Number(d.audioBytes || 0),
          lastUsedAt: d.lastUsedAt ? new Date(d.lastUsedAt).toISOString() : undefined,
          rateLimit: d.rateLimit || {},
        });
      }
    }
  } else {
    const db = readLocalDb();
    for (const item of db.groqUsage || []) {
      if (roles.includes(item.role)) {
        storedMap.set(item.role, {
          ...item,
          modelId: activeModels[item.role] || item.modelId,
        });
      }
    }
  }

  return roles.map(
    (role) => storedMap.get(role) || defaultUsageEntry(role, activeModels[role])
  );
}

export async function resetGroqModelUsage(activeModels: {
  complex: string;
  summary: string;
  stt: string;
}): Promise<GroqModelUsageDTO[]> {
  if (mongoConnected) {
    await GroqUsageModel.deleteMany({});
  } else {
    const db = readLocalDb();
    db.groqUsage = [];
    writeLocalDb(db);
  }
  return listGroqModelUsage(activeModels);
}


