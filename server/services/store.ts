import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { SessionModel } from '../models/Session.ts';
import { TranscriptSegmentModel } from '../models/TranscriptSegment.ts';
import { GeneratedArtifactModel } from '../models/GeneratedArtifact.ts';
import { NewsletterModel } from '../models/Newsletter.ts';
import { CustomTemplateModel } from '../models/CustomTemplate.ts';
import type {
  ArtifactType,
  CustomTemplateDTO,
  GeneratedArtifactDTO,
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

interface LocalDatabase {
  sessions: SessionDTO[];
  segments: TranscriptSegmentDTO[];
  artifacts: GeneratedArtifactDTO[];
  newsletters: NewsletterSubscriberDTO[];
  customTemplates: CustomTemplateDTO[];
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
  let uri = process.env.MONGODB_URI?.trim() || '';
  const user = process.env.MONGODB_USERNAME?.trim();
  const pass = process.env.MONGODB_PASSWORD?.trim();
  if (uri && user && pass && uri.includes('<username>') && uri.includes('<password>')) {
    uri = uri
      .replace('<username>', encodeURIComponent(user))
      .replace('<password>', encodeURIComponent(pass));
  }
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
    provider: doc.provider || 'openrouter',
    customPrompt: doc.customPrompt || '',
    customPreset: doc.customPreset || 'executive-brief',
    mediaMeta: doc.mediaMeta,
    transcriptionEngine: doc.transcriptionEngine || '',
    notes: doc.notes || '',
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(doc.updatedAt).toISOString(),
  };
}

export async function listSessions(): Promise<SessionDTO[]> {
  if (mongoConnected) {
    const docs = await SessionModel.find().sort({ updatedAt: -1 }).lean();
    return docs.map(docToSessionDTO);
  }
  const db = readLocalDb();
  return [...db.sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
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
        providerUsed: art.providerUsed as LlmProvider,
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
    provider: input.provider || 'openrouter',
    customPrompt: input.customPrompt || '',
    customPreset: input.customPreset || 'executive-brief',
    mediaMeta: input.mediaMeta,
    transcriptionEngine: input.transcriptionEngine || '',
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

export async function listCustomTemplates(): Promise<CustomTemplateDTO[]> {
  if (mongoConnected) {
    const docs = await CustomTemplateModel.find({}, { originalFileBase64: 0 })
      .sort({ updatedAt: -1 })
      .lean();
    return docs.map(docToCustomTemplateDTO);
  }
  const db = readLocalDb();
  return [...(db.customTemplates || [])].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export async function getCustomTemplate(templateId: string): Promise<CustomTemplateDTO | null> {
  const safeId = String(templateId || '').trim();
  if (!safeId) return null;
  if (mongoConnected) {
    const doc = await CustomTemplateModel.findOne(
      { templateId: safeId },
      { originalFileBase64: 0 }
    ).lean();
    return doc ? docToCustomTemplateDTO(doc) : null;
  }
  const db = readLocalDb();
  return (db.customTemplates || []).find((t) => t.id === safeId) || null;
}

export async function getCustomTemplateBinary(templateId: string): Promise<{
  template: CustomTemplateDTO;
  buffer: Buffer;
} | null> {
  const safeId = String(templateId || '').trim();
  if (!safeId) return null;

  if (mongoConnected) {
    const doc: any = await CustomTemplateModel.findOne({ templateId: safeId }).lean();
    if (!doc) return null;
    const base64 = typeof doc.originalFileBase64 === 'string' ? doc.originalFileBase64 : '';
    if (!base64) return null;
    return {
      template: docToCustomTemplateDTO(doc),
      buffer: Buffer.from(base64, 'base64'),
    };
  }

  const db = readLocalDb();
  const tpl = (db.customTemplates || []).find((t) => t.id === safeId);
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
  name: string;
  prompt: string;
  templateContent: string;
  sourceFormat?: TemplateSourceFormat;
  originalFileName?: string;
  originalMimeType?: string;
  binaryBuffer?: Buffer | null;
}): Promise<CustomTemplateDTO> {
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
    const updateDoc: Record<string, any> = {
      templateId,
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

  ensureTemplatesBinDir();
  const binPath = resolveTemplateBinPath(templateId);
  if (input.binaryBuffer && input.binaryBuffer.length > 0) {
    fs.writeFileSync(binPath, input.binaryBuffer);
  }
  const hasStyledBinary = fs.existsSync(binPath);

  const db = readLocalDb();
  const list = db.customTemplates || [];
  const idx = list.findIndex((t) => t.id === templateId);
  const prev = idx !== -1 ? list[idx] : undefined;
  const next: CustomTemplateDTO = {
    id: templateId,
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

export async function deleteCustomTemplate(templateId: string): Promise<boolean> {
  const safeId = String(templateId || '').trim();
  if (!safeId) return false;
  if (mongoConnected) {
    const res = await CustomTemplateModel.deleteOne({ templateId: safeId });
    return (res.deletedCount || 0) > 0;
  }
  const db = readLocalDb();
  const prevLen = (db.customTemplates || []).length;
  db.customTemplates = (db.customTemplates || []).filter((t) => t.id !== safeId);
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

