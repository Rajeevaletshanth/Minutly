import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { v4 as uuidv4 } from 'uuid';
import {
  clearSessionSegments,
  consumeStagedTemplateBinary,
  createSession,
  deleteCustomTemplate,
  deleteSession,
  deleteSingleSegment,
  getCustomTemplate,
  getCustomTemplateBinary,
  getSessionDetail,
  initDatabase,
  isMongoConnected,
  listCustomTemplates,
  listSessions,
  replaceSessionSegments,
  saveArtifact,
  stageUploadedTemplateBinary,
  subscribeNewsletter,
  updateSession,
  updateSingleSegment,
  upsertCustomTemplate,
  upsertSegment,
} from './server/services/store.ts';
import {
  answerHeardAudioQuestion,
  answerTranscriptQuestion,
  buildTemplateFromExtractedText,
  createLiveSttSession,
  explainHeardAnswerMore,
  generateArtifactContent,
  getComplexLlmModel,
  getGroqSttModel,
  getSummaryLlmModel,
  isGroqConfigured,
  isOpenRouterConfigured,
  transcribeUploadedMediaWithGroq,
  type LiveSttSession,
} from './server/services/openrouter.ts';
import {
  checkFfmpegAvailable,
  getTempUploadDir,
  parseManualTranscript,
  safeUnlink,
} from './server/services/mediaProcessor.ts';
import {
  isSupportedTemplateFile,
  parseTemplateDocumentFile,
} from './server/services/templateParser.ts';
import {
  extractStyledTemplateSlots,
  fillExcelXlsxBuffer,
  fillPdfBuffer,
  fillWordDocxBuffer,
  renderFilledDocxToPdfBuffer,
  renderFilledXlsxToPdfBuffer,
  renderMarkdownToPdfBuffer,
} from './server/services/styledTemplateEngine.ts';
import type {
  ArtifactType,
  CustomArtifactContent,
  SystemCapabilities,
} from './src/types/session.ts';

const PORT = 3000;

async function startServer() {
  await initDatabase();

  const app = express();
  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: '*' },
    maxHttpBufferSize: 25 * 1024 * 1024,
  });

  app.use(express.json({ limit: '15mb' }));

  const upload = multer({
    dest: getTempUploadDir(),
    limits: { fileSize: 250 * 1024 * 1024 },
  });

  const templateUpload = multer({
    dest: getTempUploadDir(),
    limits: { fileSize: 20 * 1024 * 1024 },
  });

  // Capabilities & Health
  app.get('/api/capabilities', async (_req, res) => {
    const ffmpegAvailable = await checkFfmpegAvailable();
    const summaryModel = getSummaryLlmModel();
    const complexModel = getComplexLlmModel();
    const payload: SystemCapabilities = {
      groqConfigured: isGroqConfigured(),
      openrouterConfigured: isOpenRouterConfigured(),
      sttModel: getGroqSttModel(),
      summaryModel,
      complexModel,
      llmModel: `${summaryModel} · ${complexModel}`,
      ffmpegAvailable,
      mongoConnected: isMongoConnected(),
    };
    res.json(payload);
  });

  // Product Newsletter Subscription (stored in minutely.newsletters)
  app.post('/api/newsletter/subscribe', async (req, res) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      const result = await subscribeNewsletter(email, 'footer');
      return res.status(result.alreadySubscribed ? 200 : 201).json({
        ok: true,
        alreadySubscribed: result.alreadySubscribed,
        subscriber: result.subscriber,
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Sessions CRUD
  app.get('/api/sessions', async (_req, res) => {
    try {
      const sessions = await listSessions();
      res.json({ sessions });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sessions', async (req, res) => {
    try {
      const session = await createSession(req.body || {});
      res.status(201).json({ session });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/sessions/:id', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) {
        return res.status(404).json({ error: 'Session not found' });
      }
      return res.json(detail);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/sessions/:id', async (req, res) => {
    try {
      const updated = await updateSession(req.params.id, req.body || {});
      if (!updated) {
        return res.status(404).json({ error: 'Session not found' });
      }
      io.to(req.params.id).emit('session:updated', updated);
      return res.json({ session: updated });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/sessions/:id', async (req, res) => {
    try {
      const removed = await deleteSession(req.params.id);
      if (!removed) {
        return res.status(404).json({ error: 'Session not found' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // One-click speaker rename / mapping / clear map
  app.patch('/api/sessions/:id/speakers', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) {
        return res.status(404).json({ error: 'Session not found' });
      }
      const { speakerId, displayName, speakerMap, clearAll } = req.body || {};

      if (clearAll === true) {
        const updated = await updateSession(req.params.id, {
          speakerMap: {},
        });
        io.to(req.params.id).emit('session:updated', updated);
        return res.json({ session: updated });
      }

      const nextMap: Record<string, string> = {
        ...detail.session.speakerMap,
        ...(speakerMap || {}),
      };
      if (speakerId && typeof displayName === 'string') {
        if (displayName.trim()) {
          nextMap[speakerId] = displayName.trim();
        } else {
          delete nextMap[speakerId];
        }
      }
      const participants = Array.from(
        new Set([...detail.session.participants, ...Object.values(nextMap)].filter(Boolean))
      );
      const updated = await updateSession(req.params.id, {
        speakerMap: nextMap,
        participants,
      });
      io.to(req.params.id).emit('session:updated', updated);
      return res.json({ session: updated });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Transcript segment editing
  app.post('/api/sessions/:id/segments', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) return res.status(404).json({ error: 'Session not found' });
      const { speakerId = 'SPEAKER_00', start = 0, end = 5, text = '' } = req.body || {};
      const seg = await upsertSegment({
        id: uuidv4(),
        sessionId: req.params.id,
        speakerId,
        start: Number(start) || 0,
        end: Number(end) || 0,
        text: String(text),
        isFinal: true,
        orderIndex: detail.segments.length,
      });
      io.to(req.params.id).emit('transcript:segment', seg);
      return res.status(201).json({ segment: seg });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/sessions/:id/segments/:segmentId', async (req, res) => {
    try {
      const updated = await updateSingleSegment(
        req.params.id,
        req.params.segmentId,
        req.body || {}
      );
      if (!updated) {
        return res.status(404).json({ error: 'Segment not found' });
      }
      io.to(req.params.id).emit('transcript:segment_updated', updated);
      return res.json({ segment: updated });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/sessions/:id/segments/:segmentId', async (req, res) => {
    try {
      const deleted = await deleteSingleSegment(req.params.id, req.params.segmentId);
      if (!deleted) {
        return res.status(404).json({ error: 'Segment not found' });
      }
      io.to(req.params.id).emit('transcript:segment_deleted', {
        sessionId: req.params.id,
        segmentId: req.params.segmentId,
      });
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/sessions/:id/segments', async (req, res) => {
    try {
      const removed = await clearSessionSegments(req.params.id);
      io.to(req.params.id).emit('transcript:cleared', { sessionId: req.params.id });
      return res.json({ ok: true, removed });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Manual transcript import (.txt, .srt, .vtt, .json)
  app.post('/api/sessions/:id/manual-transcript', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) return res.status(404).json({ error: 'Session not found' });

      const { text = '', formatHint } = req.body || {};
      const { segments, detectedSpeakers } = parseManualTranscript(
        String(text),
        req.params.id,
        formatHint
      );

      if (segments.length === 0) {
        return res.status(400).json({
          error: 'No transcript lines could be parsed. Check your text, SRT, VTT, or JSON format.',
        });
      }

      const savedSegments = await replaceSessionSegments(req.params.id, segments);
      const mergedSpeakerMap = { ...detectedSpeakers, ...detail.session.speakerMap };
      const mergedParticipants = Array.from(
        new Set([...detail.session.participants, ...Object.values(mergedSpeakerMap)].filter(Boolean))
      );

      const updatedSession = await updateSession(req.params.id, {
        sourceType: 'manual',
        status: 'ready',
        speakerMap: mergedSpeakerMap,
        participants: mergedParticipants,
        transcriptionEngine: 'manual-transcript-parser',
      });

      return res.json({
        session: updatedSession,
        segments: savedSegments,
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Media file upload & Groq Whisper Large STT transcription (MP4, MKV, MOV, WEBM, MP3, WAV, M4A)
  app.post('/api/sessions/:id/upload', upload.single('media'), async (req, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No media file uploaded.' });
    }

    let aborted = false;
    req.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
        safeUnlink(file.path);
      }
    });

    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) {
        safeUnlink(file.path);
        return res.status(404).json({ error: 'Session not found' });
      }

      await updateSession(req.params.id, {
        sourceType: 'upload',
        status: 'transcribing',
        mediaMeta: {
          filename: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
        },
      });

      const { engine, segments } = await transcribeUploadedMediaWithGroq(
        file.path,
        file.originalname,
        file.mimetype,
        req.params.id
      );

      if (aborted) {
        safeUnlink(file.path);
        await updateSession(req.params.id, { status: 'idle' });
        return;
      }

      const savedSegments = await replaceSessionSegments(req.params.id, segments);
      const updatedSession = await updateSession(req.params.id, {
        status: 'ready',
        transcriptionEngine: engine,
      });

      safeUnlink(file.path);
      return res.json({
        session: updatedSession,
        segments: savedSegments,
        engine,
      });
    } catch (err) {
      safeUnlink(file.path);
      if (aborted) {
        await updateSession(req.params.id, { status: 'idle' });
        return;
      }
      await updateSession(req.params.id, { status: 'error' });
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // AI Artifact Generation via OpenRouter (MoM, Timeline, Video Summary, Custom Notes)
  app.post('/api/sessions/:id/generate', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) return res.status(404).json({ error: 'Session not found' });

      if (detail.segments.length === 0) {
        return res.status(400).json({
          error: 'Add or transcribe audio/text before generating intelligence outputs.',
        });
      }

      const {
        outputs = detail.session.selectedOutputs,
        customPrompt = detail.session.customPrompt,
        customPreset = detail.session.customPreset,
        customTemplateContent,
        customTemplateName,
      } = req.body || {};

      await updateSession(req.params.id, {
        selectedOutputs: outputs,
        provider: 'openrouter',
        customPrompt,
        customPreset,
      });

      const requestedTypes = (['mom', 'timeline', 'videoSummary', 'custom'] as ArtifactType[]).filter(
        (t) => Boolean(outputs?.[t])
      );

      if (requestedTypes.length === 0) {
        return res.status(400).json({ error: 'Select at least one output artifact to generate.' });
      }

      // Resolve saved custom template (and styled binary slots if docx/xlsx/pdf) from DB
      let resolvedTemplateContent =
        typeof customTemplateContent === 'string' ? customTemplateContent : '';
      let resolvedTemplateName =
        typeof customTemplateName === 'string' ? customTemplateName : '';
      let styledTemplatePayload:
        | {
            templateId: string;
            sourceFormat: 'custom' | 'pdf' | 'docx' | 'xlsx' | 'txt';
            originalFileName?: string;
            extracted: Awaited<ReturnType<typeof extractStyledTemplateSlots>>;
          }
        | undefined;

      if (outputs?.custom && customPreset) {
        const savedTpl = await getCustomTemplate(String(customPreset));
        if (savedTpl) {
          resolvedTemplateContent = resolvedTemplateContent || savedTpl.templateContent;
          resolvedTemplateName = resolvedTemplateName || savedTpl.name;
        }
        const tplBin = await getCustomTemplateBinary(String(customPreset));
        if (
          tplBin &&
          (tplBin.template.sourceFormat === 'docx' ||
            tplBin.template.sourceFormat === 'xlsx' ||
            tplBin.template.sourceFormat === 'pdf')
        ) {
          try {
            const extracted = await extractStyledTemplateSlots(
              tplBin.buffer,
              tplBin.template.sourceFormat
            );
            if (extracted.slots.length > 0 || tplBin.template.sourceFormat === 'pdf') {
              styledTemplatePayload = {
                templateId: tplBin.template.id,
                sourceFormat: tplBin.template.sourceFormat,
                originalFileName: tplBin.template.originalFileName,
                extracted,
              };
            }
          } catch {
            // Fall back cleanly to text template synthesis if binary slot scan fails
          }
        }
      }

      const results: Record<string, unknown> = {};
      for (const artType of requestedTypes) {
        const content = await generateArtifactContent(
          detail.session,
          detail.segments,
          artType,
          customPrompt,
          customPreset,
          resolvedTemplateContent,
          resolvedTemplateName,
          artType === 'custom' ? styledTemplatePayload : undefined
        );
        const saved = await saveArtifact(req.params.id, artType, 'openrouter', content);
        results[artType] = saved;
      }

      return res.json({ artifacts: results });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Save manual artifact edits
  app.put('/api/sessions/:id/artifacts/:type', async (req, res) => {
    try {
      const artType = req.params.type as ArtifactType;
      if (!['mom', 'timeline', 'videoSummary', 'custom'].includes(artType)) {
        return res.status(400).json({ error: 'Invalid artifact type' });
      }
      const detail = await getSessionDetail(req.params.id);
      if (!detail) return res.status(404).json({ error: 'Session not found' });

      const saved = await saveArtifact(
        req.params.id,
        artType,
        'openrouter',
        req.body.content
      );
      return res.json({ artifact: saved });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Download filled styled Word (.docx), Excel (.xlsx), or PDF (.pdf), plus always-available ?format=pdf conversion
  app.get('/api/sessions/:id/artifacts/custom/download', async (req, res) => {
    try {
      const detail = await getSessionDetail(req.params.id);
      if (!detail) return res.status(404).json({ error: 'Session not found' });

      const customArtifact = detail.artifacts.custom;
      if (!customArtifact) {
        return res.status(404).json({ error: 'No generated Custom Notes artifact found for this session.' });
      }
      const content = customArtifact.content as CustomArtifactContent;
      const requestedFormat =
        typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : '';
      const wantsPdf = requestedFormat === 'pdf';

      const templateId = content.templateId || detail.session.customPreset || '';
      const tplBin = templateId ? await getCustomTemplateBinary(templateId) : null;

      if (!tplBin) {
        if (wantsPdf) {
          const slug =
            (content.preset || detail.session.title || 'custom-notes')
              .replace(/[^a-zA-Z0-9._-]+/g, '-')
              .slice(0, 60) || 'custom-notes';
          const pdfBuffer = await renderMarkdownToPdfBuffer(
            content.preset || detail.session.title || 'Custom Notes',
            content.markdown || ''
          );
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `attachment; filename="${slug}-notes.pdf"`);
          return res.send(pdfBuffer);
        }
        return res.status(404).json({
          error: 'No styled original Word, Excel, or PDF binary is attached to this template.',
        });
      }

      const format = tplBin.template.sourceFormat;
      const baseSlug =
        (tplBin.template.originalFileName || tplBin.template.name || 'template')
          .replace(/\.[^.]+$/, '')
          .replace(/[^a-zA-Z0-9._-]+/g, '-')
          .slice(0, 60) || 'template';

      let outBuffer: Buffer;
      let contentType = 'application/octet-stream';
      let ext = 'bin';

      if (format === 'docx') {
        const filledDocx = await fillWordDocxBuffer(
          tplBin.buffer,
          content.filledFields || [],
          content.tableAppends
        );
        if (wantsPdf) {
          outBuffer = await renderFilledDocxToPdfBuffer(
            filledDocx,
            tplBin.template.name || detail.session.title
          );
          contentType = 'application/pdf';
          ext = 'pdf';
        } else {
          outBuffer = filledDocx;
          contentType =
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
          ext = 'docx';
        }
      } else if (format === 'xlsx') {
        const filledXlsx = await fillExcelXlsxBuffer(tplBin.buffer, content.filledFields || []);
        if (wantsPdf) {
          outBuffer = await renderFilledXlsxToPdfBuffer(
            filledXlsx,
            tplBin.template.name || detail.session.title
          );
          contentType = 'application/pdf';
          ext = 'pdf';
        } else {
          outBuffer = filledXlsx;
          contentType =
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          ext = 'xlsx';
        }
      } else if (format === 'pdf') {
        outBuffer = await fillPdfBuffer(
          tplBin.buffer,
          content.filledFields || [],
          tplBin.template.name,
          content.markdown || ''
        );
        contentType = 'application/pdf';
        ext = 'pdf';
      } else if (wantsPdf) {
        outBuffer = await renderMarkdownToPdfBuffer(
          tplBin.template.name || detail.session.title || 'Custom Notes',
          content.markdown || ''
        );
        contentType = 'application/pdf';
        ext = 'pdf';
      } else {
        outBuffer = Buffer.from(content.markdown || '', 'utf-8');
        contentType = 'text/plain; charset=utf-8';
        ext = 'txt';
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${baseSlug}-filled.${ext}"`
      );
      return res.send(outBuffer);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Custom Synthesis Templates CRUD & File Upload Parser (PDF, Word, Excel, TXT)
  app.get('/api/templates', async (_req, res) => {
    try {
      const templates = await listCustomTemplates();
      return res.json({
        templates,
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/templates', async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      const templateContent =
        typeof req.body?.templateContent === 'string' ? req.body.templateContent.trim() : '';
      const id = typeof req.body?.id === 'string' ? req.body.id.trim() : undefined;
      const sourceFormat =
        typeof req.body?.sourceFormat === 'string' ? req.body.sourceFormat.trim() : 'custom';
      const originalFileName =
        typeof req.body?.originalFileName === 'string'
          ? req.body.originalFileName.trim()
          : undefined;
      const originalMimeType =
        typeof req.body?.originalMimeType === 'string'
          ? req.body.originalMimeType.trim()
          : undefined;
      const stagedTemplateKey =
        typeof req.body?.stagedTemplateKey === 'string'
          ? req.body.stagedTemplateKey.trim()
          : '';

      if (!name) {
        return res.status(400).json({ error: 'Template name is required.' });
      }
      if (!prompt && !templateContent) {
        return res
          .status(400)
          .json({ error: 'Provide synthesis instructions or template structure content.' });
      }

      const binaryBuffer = stagedTemplateKey
        ? consumeStagedTemplateBinary(stagedTemplateKey)
        : null;

      const template = await upsertCustomTemplate({
        id,
        name,
        prompt: prompt || `Follow the "${name}" template structure using the transcript.`,
        templateContent,
        sourceFormat: sourceFormat as any,
        originalFileName,
        originalMimeType,
        binaryBuffer,
      });
      return res.status(201).json({
        template,
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/templates/parse-file', templateUpload.single('templateFile'), async (req, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No template file uploaded.' });
    }

    try {
      if (!isSupportedTemplateFile(file.originalname)) {
        return res.status(400).json({
          error:
            'Unsupported file type. Upload a PDF (.pdf), Word (.docx/.doc), Excel (.xlsx/.xls/.csv), or Text (.txt/.md) file.',
        });
      }

      const parsedDoc = await parseTemplateDocumentFile(file.path, file.originalname);
      const structured = await buildTemplateFromExtractedText(
        parsedDoc.extractedText,
        parsedDoc.suggestedName,
        parsedDoc.sourceFormat
      );

      // Stage original styled binary (Word/Excel/PDF) so saving persists colors, fonts, & layout
      let stagedTemplateKey: string | undefined;
      if (
        parsedDoc.sourceFormat === 'docx' ||
        parsedDoc.sourceFormat === 'xlsx' ||
        parsedDoc.sourceFormat === 'pdf'
      ) {
        const rawBytes = fs.readFileSync(file.path);
        stagedTemplateKey = stageUploadedTemplateBinary(rawBytes);
      }

      return res.json({
        name: structured.name,
        prompt: structured.prompt,
        templateContent: structured.templateContent,
        rawExtractedText: parsedDoc.extractedText,
        sourceFormat: parsedDoc.sourceFormat,
        originalFileName: file.originalname,
        originalMimeType: file.mimetype,
        stagedTemplateKey,
        hasStyledBinary: Boolean(stagedTemplateKey),
      });
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    } finally {
      safeUnlink(file.path);
    }
  });

  app.delete('/api/templates/:id', async (req, res) => {
    try {
      const deleted = await deleteCustomTemplate(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Template not found.' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Floating Quick-Listen: capture short audio clip -> fast 1-3 line answer + on-demand Explain More
  app.post('/api/quick-listen/answer', upload.single('audio'), async (req, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No audio recording received.' });
    }

    try {
      const result = await answerHeardAudioQuestion(
        file.path,
        file.originalname || 'quick-listen.webm',
        file.mimetype || 'audio/webm'
      );

      if (!result.questionText) {
        return res.status(400).json({
          error: 'No clear speech was detected in that clip. Try listening again.',
        });
      }

      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    } finally {
      safeUnlink(file.path);
    }
  });

  app.post('/api/quick-listen/explain', async (req, res) => {
    try {
      const questionText = String(req.body?.questionText || '').trim();
      const answerMarkdown = String(req.body?.answerMarkdown || '').trim();
      if (!questionText || !answerMarkdown) {
        return res.status(400).json({ error: 'Question and initial answer are required.' });
      }
      const result = await explainHeardAnswerMore(questionText, answerMarkdown);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/transcripts/answer-question', async (req, res) => {
    try {
      const questionText = String(req.body?.questionText || '').trim();
      const contextText = String(req.body?.contextText || '').trim();
      const sessionTitle = String(req.body?.sessionTitle || '').trim();
      if (!questionText) {
        return res.status(400).json({ error: 'Question text is required.' });
      }
      const result = await answerTranscriptQuestion(questionText, contextText, sessionTitle);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Serve Mongoose schemas for local MERN setup reference
  app.get('/api/schemas', (_req, res) => {
    try {
      const sessionSchema = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'models', 'Session.ts'),
        'utf-8'
      );
      const segmentSchema = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'models', 'TranscriptSegment.ts'),
        'utf-8'
      );
      const artifactSchema = fs.readFileSync(
        path.resolve(process.cwd(), 'server', 'models', 'GeneratedArtifact.ts'),
        'utf-8'
      );
      res.json({ sessionSchema, segmentSchema, artifactSchema });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Socket.io Real-Time Audio Streaming -> Groq Whisper Large STT
  const activeLiveSessions = new Map<string, LiveSttSession>();

  io.on('connection', (socket) => {
    let joinedSessionId: string | null = null;

    socket.on('session:join', ({ sessionId }: { sessionId: string }) => {
      if (joinedSessionId) {
        socket.leave(joinedSessionId);
      }
      joinedSessionId = sessionId;
      socket.join(sessionId);
    });

    socket.on('capture:start', async ({ sessionId }: { sessionId: string }) => {
      try {
        const existing = activeLiveSessions.get(socket.id);
        if (existing) existing.close();

        await updateSession(sessionId, { sourceType: 'live', status: 'capturing' });
        io.to(sessionId).emit('capture:status', { status: 'capturing' });

        const liveSession = createLiveSttSession(
          sessionId,
          async (segment) => {
            await upsertSegment(segment);
            io.to(sessionId).emit('transcript:segment', segment);
          },
          (errorMessage) => {
            io.to(sessionId).emit('capture:error', { error: errorMessage });
          },
          async (engine) => {
            await updateSession(sessionId, { transcriptionEngine: engine });
            io.to(sessionId).emit('capture:engine', { engine });
          },
          () => {
            io.to(sessionId).emit('capture:chunk_done', { sessionId });
          }
        );

        activeLiveSessions.set(socket.id, liveSession);
      } catch (err) {
        socket.emit('capture:error', { error: (err as Error).message });
      }
    });

    socket.on(
      'audio:chunk',
      ({
        chunk,
        mimeType,
        startOffsetSec,
        overlapSec,
      }: {
        sessionId: string;
        chunk: ArrayBuffer;
        mimeType: string;
        startOffsetSec?: number;
        overlapSec?: number;
      }) => {
        const liveSession = activeLiveSessions.get(socket.id);
        if (!liveSession || !chunk) return;
        liveSession.sendChunk(Buffer.from(chunk), mimeType || 'audio/wav', {
          startOffsetSec,
          overlapSec,
        });
      }
    );

    socket.on('capture:stop', async ({ sessionId }: { sessionId: string }) => {
      const liveSession = activeLiveSessions.get(socket.id);
      if (liveSession) {
        activeLiveSessions.delete(socket.id);
        await liveSession.close();
      }
      if (sessionId) {
        await updateSession(sessionId, { status: 'ready' });
        io.to(sessionId).emit('capture:status', { status: 'ready' });
      }
    });

    socket.on('disconnect', async () => {
      const liveSession = activeLiveSessions.get(socket.id);
      if (liveSession) {
        activeLiveSessions.delete(socket.id);
        await liveSession.close();
      }
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Minutly running at http://localhost:${PORT}`);
  });
}

startServer();
