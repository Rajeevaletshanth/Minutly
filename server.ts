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
  createSession,
  deleteSession,
  deleteSingleSegment,
  getSessionDetail,
  initDatabase,
  isMongoConnected,
  listSessions,
  replaceSessionSegments,
  saveArtifact,
  subscribeNewsletter,
  updateSession,
  updateSingleSegment,
  upsertSegment,
} from './server/services/store.ts';
import {
  createLiveOpenRouterSession,
  generateArtifactContent,
  getOpenRouterLlmModel,
  getOpenRouterSttModel,
  isOpenRouterConfigured,
  transcribeUploadedMediaWithOpenRouter,
  type LiveOpenRouterSession,
} from './server/services/openrouter.ts';
import {
  checkFfmpegAvailable,
  getTempUploadDir,
  parseManualTranscript,
  safeUnlink,
} from './server/services/mediaProcessor.ts';
import type { ArtifactType, SystemCapabilities } from './src/types/session.ts';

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

  // Capabilities & Health
  app.get('/api/capabilities', async (_req, res) => {
    const ffmpegAvailable = await checkFfmpegAvailable();
    const payload: SystemCapabilities = {
      openrouterConfigured: isOpenRouterConfigured(),
      sttModel: getOpenRouterSttModel(),
      llmModel: getOpenRouterLlmModel(),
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

  // Media file upload & OpenRouter STT transcription (MP4, MKV, MOV, WEBM, MP3, WAV, M4A)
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

      const { engine, segments } = await transcribeUploadedMediaWithOpenRouter(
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

      const results: Record<string, unknown> = {};
      for (const artType of requestedTypes) {
        const content = await generateArtifactContent(
          detail.session,
          detail.segments,
          artType,
          customPrompt,
          customPreset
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

  // Socket.io Real-Time Audio Streaming -> OpenRouter STT
  const activeLiveSessions = new Map<string, LiveOpenRouterSession>();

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

        const liveSession = createLiveOpenRouterSession(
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
          }
        );

        activeLiveSessions.set(socket.id, liveSession);
      } catch (err) {
        socket.emit('capture:error', { error: (err as Error).message });
      }
    });

    socket.on(
      'audio:chunk',
      ({ chunk, mimeType }: { sessionId: string; chunk: ArrayBuffer; mimeType: string }) => {
        const liveSession = activeLiveSessions.get(socket.id);
        if (!liveSession || !chunk) return;
        liveSession.sendChunk(Buffer.from(chunk), mimeType || 'audio/webm');
      }
    );

    socket.on('capture:stop', async ({ sessionId }: { sessionId: string }) => {
      const liveSession = activeLiveSessions.get(socket.id);
      if (liveSession) {
        liveSession.close();
        activeLiveSessions.delete(socket.id);
      }
      if (sessionId) {
        await updateSession(sessionId, { status: 'ready' });
        io.to(sessionId).emit('capture:status', { status: 'ready' });
      }
    });

    socket.on('disconnect', () => {
      const liveSession = activeLiveSessions.get(socket.id);
      if (liveSession) {
        liveSession.close();
        activeLiveSessions.delete(socket.id);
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
