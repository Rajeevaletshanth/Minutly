import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { v4 as uuidv4 } from 'uuid';
import {
  authenticateEmailUser,
  clearSessionSegments,
  consumeStagedTemplateBinary,
  createSession,
  createUserAuthSession,
  deleteCustomTemplate,
  deleteSession,
  deleteSingleSegment,
  deleteUserAuthSession,
  getAuthenticatedUserByToken,
  getCustomTemplate,
  getCustomTemplateBinary,
  getPublicUserById,
  getSessionDetail,
  initDatabase,
  isMongoConnected,
  listCustomTemplates,
  listGroqModelUsage,
  listSessions,
  registerEmailUser,
  replaceSessionSegments,
  resetGroqModelUsage,
  saveArtifact,
  stageUploadedTemplateBinary,
  subscribeNewsletter,
  updateSession,
  updateSingleSegment,
  upsertCustomTemplate,
  upsertGoogleUser,
  upsertSegment,
} from './server/services/store.ts';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  consumeOAuthState,
  createOAuthState,
  createShortLivedDirectToken,
  getRedirectUri,
  isAllowedCorsOrigin,
  isAllowedRequestOrigin,
  isGoogleOAuthConfigured,
  renderOAuthCallbackHtml,
  verifyShortLivedDirectToken,
} from './server/services/auth.ts';
import {
  answerHeardAudioQuestion,
  answerTranscriptQuestion,
  buildTemplateFromExtractedText,
  // checkHfSpaceHealth,
  createLiveSttSession,
  explainHeardAnswerMore,
  generateArtifactContent,
  getComplexLlmModel,
  // getDefaultHfSpaceUrl,
  getGroqSttModel,
  getSummaryLlmModel,
  isGroqConfigured,
  // isHfTokenConfigured,
  // normalizeHfSpaceUrl,
  normalizeSttEngine,
  transcribeUploadedMediaWithGroq,
  type LiveSttSession,
} from './server/services/groqAi.ts';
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
  AuthUserDTO,
  CustomArtifactContent,
  GroqUsageSummaryDTO,
  SttEngineId,
  SystemCapabilities,
} from './src/types/session.ts';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  // Never block port binding indefinitely if remote MongoDB DNS/TLS is slow on cold start
  await Promise.race([
    initDatabase().catch((err) => {
      console.warn('[Startup] Database init warning:', (err as Error).message);
      return false;
    }),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);

  const app = express();
  // Required behind Fly.io / Vercel / AI Studio HTTPS proxies so Secure cookies persist cleanly
  app.set('trust proxy', 1);

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    },
    maxHttpBufferSize: 25 * 1024 * 1024,
  });

  // CORS for direct cross-origin uploads & Socket.io polling (e.g. minutly.avenor.lk -> minutly.fly.dev)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedCorsOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  app.use(express.json({ limit: '15mb' }));
  app.use(cookieParser());

  // Lightweight readiness endpoints for Fly.io HTTP health checks
  app.get(['/healthz', '/api/health'], (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'minutly',
      mongoConnected: isMongoConnected(),
    });
  });

  const BASE_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  const STATE_COOKIE_BASE = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  async function resolveRequestUser(req: express.Request): Promise<AuthUserDTO | null> {
    const authHeader = req.headers.authorization;
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    if (bearer && bearer.startsWith('direct.')) {
      const uid = verifyShortLivedDirectToken(bearer);
      if (uid) {
        return getPublicUserById(uid);
      }
      return null;
    }
    const cookieToken =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? req.cookies[SESSION_COOKIE_NAME]
        : undefined;
    return getAuthenticatedUserByToken(bearer || cookieToken);
  }

  function hasCookieAuthWithoutAllowedOrigin(req: express.Request): boolean {
    const hasCookie = Boolean(req.cookies?.[SESSION_COOKIE_NAME]);
    const hasOrigin = Boolean(req.headers.origin);
    if (hasCookie && hasOrigin && !isAllowedRequestOrigin(req)) {
      return true;
    }
    return false;
  }

  async function resolveAuthorizedSession(
    req: express.Request,
    res: express.Response,
    sessionId: string
  ) {
    const authUser = await resolveRequestUser(req);
    if (!authUser) {
      res.status(401).json({ error: 'Sign in required to access saved sessions.' });
      return null;
    }
    const detail = await getSessionDetail(sessionId);
    if (!detail) {
      res.status(404).json({ error: 'Session not found' });
      return null;
    }
    if (!detail.session.userId || detail.session.userId !== authUser.id) {
      res.status(403).json({ error: 'You do not have access to this session.' });
      return null;
    }
    return detail;
  }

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
      sttModel: getGroqSttModel(),
      // defaultHfSpaceUrl: getDefaultHfSpaceUrl(),
      // hfTokenConfigured: isHfTokenConfigured(),
      summaryModel,
      complexModel,
      llmModel: `${summaryModel} · ${complexModel}`,
      ffmpegAvailable,
      mongoConnected: isMongoConnected(),
      googleOAuthConfigured: isGoogleOAuthConfigured(),
    };
    res.json(payload);
  });

  /*
  // Disabled: Hugging Face Space live STT health check
  app.get('/api/stt/hf-health', async (req, res) => {
    try {
      const rawSpaceUrl =
        typeof req.query.spaceUrl === 'string' ? req.query.spaceUrl : undefined;
      const health = await checkHfSpaceHealth(rawSpaceUrl);
      return res.json(health);
    } catch (err) {
      return res.status(400).json({
        ok: false,
        status: 400,
        state: 'misconfigured',
        message: (err as Error).message,
      });
    }
  });
  */

  // ============================================================================
  // User Authentication Routes (Manual Email + Google OAuth -> Node + MongoDB)
  // ============================================================================

  app.get(['/api/auth/me', '/api/auth/status'], async (req, res) => {
    try {
      const user = await resolveRequestUser(req);
      return res.json({
        authenticated: Boolean(user),
        connected: Boolean(user),
        user,
        googleOAuthConfigured: isGoogleOAuthConfigured(),
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // Short-lived signed token for direct cross-origin large media uploads (bypasses Vercel 4.5MB limit)
  app.get('/api/auth/direct-token', async (req, res) => {
    try {
      const user = await resolveRequestUser(req);
      if (!user) {
        return res.json({ token: null });
      }
      return res.json({ token: createShortLivedDirectToken(user.id) });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      if (hasCookieAuthWithoutAllowedOrigin(req)) {
        return res.status(403).json({ error: 'Forbidden origin' });
      }
      const rawName = req.body?.name;
      const rawEmail = req.body?.email;
      const rawPassword = req.body?.password;

      if (typeof rawEmail !== 'string' || typeof rawPassword !== 'string') {
        return res.status(400).json({ error: 'Email and password must be valid text values.' });
      }
      const email = rawEmail.trim().toLowerCase();
      const name = typeof rawName === 'string' ? rawName.trim() : '';

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      if (rawPassword.length < 8 || rawPassword.length > 128) {
        return res
          .status(400)
          .json({ error: 'Password must be between 8 and 128 characters.' });
      }
      if (!name) {
        return res.status(400).json({ error: 'Please enter your full name.' });
      }

      const user = await registerEmailUser({ name, email, password: rawPassword });
      const session = await createUserAuthSession(
        user.id,
        String(req.headers['user-agent'] || '')
      );
      res.cookie(SESSION_COOKIE_NAME, session.rawToken, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: SESSION_TTL_MS,
      });

      return res.status(201).json({
        authenticated: true,
        user,
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      const msg = (err as Error).message || 'Registration failed.';
      const status = msg.includes('already exists') ? 409 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      if (hasCookieAuthWithoutAllowedOrigin(req)) {
        return res.status(403).json({ error: 'Forbidden origin' });
      }
      const rawEmail = req.body?.email;
      const rawPassword = req.body?.password;

      if (typeof rawEmail !== 'string' || typeof rawPassword !== 'string') {
        return res.status(400).json({ error: 'Email and password must be valid text values.' });
      }
      const email = rawEmail.trim().toLowerCase();
      if (!email || !rawPassword) {
        return res.status(400).json({ error: 'Email and password are required.' });
      }

      const user = await authenticateEmailUser({ email, password: rawPassword });
      const session = await createUserAuthSession(
        user.id,
        String(req.headers['user-agent'] || '')
      );
      res.cookie(SESSION_COOKIE_NAME, session.rawToken, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: SESSION_TTL_MS,
      });

      return res.json({
        authenticated: true,
        user,
        storage: isMongoConnected() ? 'mongodb' : 'local',
      });
    } catch (err) {
      return res.status(401).json({ error: (err as Error).message || 'Invalid credentials.' });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    try {
      if (req.cookies?.[SESSION_COOKIE_NAME] && !isAllowedRequestOrigin(req)) {
        return res.status(403).json({ error: 'Forbidden origin' });
      }
      const token =
        typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
          ? req.cookies[SESSION_COOKIE_NAME]
          : undefined;
      await deleteUserAuthSession(token);
      res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/auth/google/url', (_req, res) => {
    const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
    const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      return res.status(500).json({
        error: 'Google Sign-In is currently unavailable. Please sign in using email and password.',
      });
    }

    const { state, nonce } = createOAuthState();
    res.cookie(OAUTH_STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
    });

    return res.json({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce =
      typeof req.cookies?.[OAUTH_STATE_COOKIE_NAME] === 'string'
        ? req.cookies[OAUTH_STATE_COOKIE_NAME]
        : undefined;

    res.clearCookie(OAUTH_STATE_COOKIE_NAME, STATE_COOKIE_BASE);

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      return res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid OAuth state'));
    }

    try {
      const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: process.env['GOOGLE_CLIENT_ID'] || '',
          client_secret: process.env['GOOGLE_CLIENT_SECRET'] || '',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const profileResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
        },
      });
      if (!profileResp.ok) {
        throw new Error('Could not fetch Google profile.');
      }

      const profile = (await profileResp.json()) as {
        sub?: string;
        email?: string;
        name?: string;
        picture?: string;
      };
      if (!profile.sub || !profile.email) {
        throw new Error('Google profile did not return a valid email address.');
      }

      const user = await upsertGoogleUser({
        googleSub: profile.sub,
        email: profile.email,
        name: profile.name || profile.email.split('@')[0],
        avatarUrl: profile.picture,
      });

      const session = await createUserAuthSession(
        user.id,
        String(req.headers['user-agent'] || '')
      );

      res.cookie(SESSION_COOKIE_NAME, session.rawToken, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: SESSION_TTL_MS,
      });

      return res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('Google OAuth callback error:', err);
      return res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Google sign-in failed. Please try again.'));
    }
  });

  // ============================================================================
  // Settings: Groq Model Usage Telemetry (Complex, Normal, STT)
  // ============================================================================

  app.get('/api/settings/usage', async (_req, res) => {
    try {
      const models = await listGroqModelUsage({
        complex: getComplexLlmModel(),
        summary: getSummaryLlmModel(),
        stt: getGroqSttModel(),
      });
      const payload: GroqUsageSummaryDTO = {
        groqConfigured: isGroqConfigured(),
        storage: isMongoConnected() ? 'mongodb' : 'local',
        models,
        updatedAt: new Date().toISOString(),
      };
      return res.json(payload);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/settings/usage/reset', async (req, res) => {
    try {
      if (hasCookieAuthWithoutAllowedOrigin(req)) {
        return res.status(403).json({ error: 'Forbidden origin' });
      }
      const models = await resetGroqModelUsage({
        complex: getComplexLlmModel(),
        summary: getSummaryLlmModel(),
        stt: getGroqSttModel(),
      });
      const payload: GroqUsageSummaryDTO = {
        groqConfigured: isGroqConfigured(),
        storage: isMongoConnected() ? 'mongodb' : 'local',
        models,
        updatedAt: new Date().toISOString(),
      };
      return res.json(payload);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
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

  // Sessions CRUD (authenticated users only; guests persist in browser localStorage)
  app.get('/api/sessions', async (req, res) => {
    try {
      const authUser = await resolveRequestUser(req);
      if (!authUser) {
        return res.status(401).json({ error: 'Sign in required to load account sessions.' });
      }
      const sessions = await listSessions(authUser.id);
      return res.json({ sessions });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/sessions', async (req, res) => {
    try {
      const authUser = await resolveRequestUser(req);
      if (!authUser) {
        return res.status(401).json({ error: 'Sign in required to create account sessions.' });
      }
      const session = await createSession({
        ...(req.body || {}),
        userId: authUser.id,
      });
      return res.status(201).json({ session });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/sessions/:id', async (req, res) => {
    try {
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
      return res.json(detail);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/sessions/:id', async (req, res) => {
    try {
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;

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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) {
        safeUnlink(file.path);
        return;
      }

      const sttEngine = normalizeSttEngine(req.body?.sttEngine || detail.session.sttEngine);
      // Disabled Hugging Face Space URL handling:
      // const rawSpaceUrl = typeof req.body?.hfSpaceUrl === 'string' ? req.body.hfSpaceUrl.trim() : detail.session.hfSpaceUrl;
      // const normalizedHfUrl = '';

      await updateSession(req.params.id, {
        sourceType: 'upload',
        status: 'transcribing',
        sttEngine,
        // hfSpaceUrl: normalizedHfUrl,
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
        req.params.id,
        { sttEngine }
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;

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
        provider: 'groq',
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
        const ownerId = detail.session.userId || '';
        const savedTpl = await getCustomTemplate(String(customPreset), ownerId);
        if (savedTpl) {
          resolvedTemplateContent = resolvedTemplateContent || savedTpl.templateContent;
          resolvedTemplateName = resolvedTemplateName || savedTpl.name;
        }
        const tplBin = await getCustomTemplateBinary(String(customPreset), ownerId);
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
        const saved = await saveArtifact(req.params.id, artType, 'groq', content);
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;

      const saved = await saveArtifact(
        req.params.id,
        artType,
        'groq',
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
      const detail = await resolveAuthorizedSession(req, res, req.params.id);
      if (!detail) return;

      const customArtifact = detail.artifacts.custom;
      if (!customArtifact) {
        return res.status(404).json({ error: 'No generated Custom Notes artifact found for this session.' });
      }
      const content = customArtifact.content as CustomArtifactContent;
      const requestedFormat =
        typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : '';
      const wantsPdf = requestedFormat === 'pdf';

      const templateId = content.templateId || detail.session.customPreset || '';
      const ownerId = detail.session.userId || '';
      const tplBin = templateId ? await getCustomTemplateBinary(templateId, ownerId) : null;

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
  app.get('/api/templates', async (req, res) => {
    try {
      const authUser = await resolveRequestUser(req);
      if (!authUser) {
        return res.status(401).json({ error: 'Sign in required to load saved templates.' });
      }
      const templates = await listCustomTemplates(authUser.id);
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
      const authUser = await resolveRequestUser(req);
      if (!authUser) {
        return res.status(401).json({ error: 'Sign in required to save templates to your account.' });
      }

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
        userId: authUser.id,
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
      const msg = (err as Error).message || 'Failed to save template.';
      const status = msg.includes('permission') ? 403 : 500;
      return res.status(status).json({ error: msg });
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

      const authUser = await resolveRequestUser(req);
      const isGuest = !authUser || req.query.guest === '1' || req.query.guest === 'true';

      const parsedDoc = await parseTemplateDocumentFile(file.path, file.originalname);
      const structured = await buildTemplateFromExtractedText(
        parsedDoc.extractedText,
        parsedDoc.suggestedName,
        parsedDoc.sourceFormat
      );

      let stagedTemplateKey: string | undefined;
      let guestBinaryBase64: string | undefined;
      if (
        parsedDoc.sourceFormat === 'docx' ||
        parsedDoc.sourceFormat === 'xlsx' ||
        parsedDoc.sourceFormat === 'pdf'
      ) {
        const rawBytes = fs.readFileSync(file.path);
        if (isGuest) {
          // Guests store styled template binaries inside browser localStorage (cap ~3MB raw)
          if (rawBytes.length <= 3 * 1024 * 1024) {
            guestBinaryBase64 = rawBytes.toString('base64');
          }
        } else {
          stagedTemplateKey = stageUploadedTemplateBinary(rawBytes);
        }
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
        guestBinaryBase64,
        hasStyledBinary: Boolean(stagedTemplateKey || guestBinaryBase64),
      });
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    } finally {
      safeUnlink(file.path);
    }
  });

  app.delete('/api/templates/:id', async (req, res) => {
    try {
      const authUser = await resolveRequestUser(req);
      if (!authUser) {
        return res.status(401).json({ error: 'Sign in required to delete saved templates.' });
      }
      const deleted = await deleteCustomTemplate(req.params.id, authUser.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Template not found.' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // Stateless Guest Processing Endpoints (No DB persistence; client uses localStorage)
  // ============================================================================

  app.post('/api/guest/manual-transcript', async (req, res) => {
    try {
      const { text = '', formatHint, sessionId = 'guest-session' } = req.body || {};
      const { segments, detectedSpeakers } = parseManualTranscript(
        String(text),
        String(sessionId),
        formatHint
      );

      if (segments.length === 0) {
        return res.status(400).json({
          error: 'No transcript lines could be parsed. Check your text, SRT, VTT, or JSON format.',
        });
      }

      return res.json({ segments, detectedSpeakers });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/guest/upload', upload.single('media'), async (req, res) => {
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
      const sessionId = String(req.body?.sessionId || `guest-${uuidv4()}`);
      const sttEngine = normalizeSttEngine(req.body?.sttEngine);

      const { engine, segments } = await transcribeUploadedMediaWithGroq(
        file.path,
        file.originalname,
        file.mimetype,
        sessionId,
        { sttEngine }
      );

      if (aborted) {
        safeUnlink(file.path);
        return;
      }

      safeUnlink(file.path);
      return res.json({
        engine,
        segments,
        mediaMeta: {
          filename: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
        },
      });
    } catch (err) {
      safeUnlink(file.path);
      if (aborted) return;
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/guest/generate', async (req, res) => {
    try {
      const {
        session,
        segments,
        outputs,
        customPrompt = '',
        customPreset = 'executive-brief',
        customTemplateContent = '',
        customTemplateName = '',
        guestTemplateBinaryBase64,
        guestTemplateSourceFormat,
        guestTemplateOriginalFileName,
      } = req.body || {};

      if (!session || typeof session !== 'object' || !session.id) {
        return res.status(400).json({ error: 'Valid session metadata is required.' });
      }
      if (!Array.isArray(segments) || segments.length === 0) {
        return res.status(400).json({
          error: 'Add or transcribe audio/text before generating intelligence outputs.',
        });
      }

      const activeOutputs = outputs || session.selectedOutputs;
      const requestedTypes = (['mom', 'timeline', 'videoSummary', 'custom'] as ArtifactType[]).filter(
        (t) => Boolean(activeOutputs?.[t])
      );
      if (requestedTypes.length === 0) {
        return res.status(400).json({ error: 'Select at least one output artifact to generate.' });
      }

      let styledTemplatePayload:
        | {
            templateId: string;
            sourceFormat: 'custom' | 'pdf' | 'docx' | 'xlsx' | 'txt';
            originalFileName?: string;
            extracted: Awaited<ReturnType<typeof extractStyledTemplateSlots>>;
          }
        | undefined;

      if (
        activeOutputs?.custom &&
        typeof guestTemplateBinaryBase64 === 'string' &&
        guestTemplateBinaryBase64.trim() &&
        (guestTemplateSourceFormat === 'docx' ||
          guestTemplateSourceFormat === 'xlsx' ||
          guestTemplateSourceFormat === 'pdf')
      ) {
        try {
          const tplBuffer = Buffer.from(guestTemplateBinaryBase64, 'base64');
          const extracted = await extractStyledTemplateSlots(
            tplBuffer,
            guestTemplateSourceFormat
          );
          if (extracted.slots.length > 0 || guestTemplateSourceFormat === 'pdf') {
            styledTemplatePayload = {
              templateId: String(customPreset || 'guest-template'),
              sourceFormat: guestTemplateSourceFormat,
              originalFileName: guestTemplateOriginalFileName,
              extracted,
            };
          }
        } catch {
          // Fall back cleanly to text template synthesis if binary slot scan fails
        }
      }

      const now = new Date().toISOString();
      const results: Record<string, unknown> = {};
      for (const artType of requestedTypes) {
        const content = await generateArtifactContent(
          session,
          segments,
          artType,
          customPrompt,
          customPreset,
          typeof customTemplateContent === 'string' ? customTemplateContent : '',
          typeof customTemplateName === 'string' ? customTemplateName : '',
          artType === 'custom' ? styledTemplatePayload : undefined
        );
        results[artType] = {
          id: `${session.id}-art-${artType}`,
          sessionId: session.id,
          type: artType,
          providerUsed: 'groq',
          content,
          updatedAt: now,
        };
      }

      return res.json({ artifacts: results });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/guest/artifacts/custom/download', async (req, res) => {
    try {
      const {
        sessionTitle = 'Custom Notes',
        content,
        templateName,
        sourceFormat,
        originalFileName,
        guestTemplateBinaryBase64,
        format: requestedFormatRaw,
      } = req.body || {};

      if (!content || typeof content !== 'object') {
        return res.status(400).json({ error: 'Generated custom notes content is required.' });
      }
      const typedContent = content as CustomArtifactContent;
      const requestedFormat =
        typeof requestedFormatRaw === 'string' ? requestedFormatRaw.trim().toLowerCase() : '';
      const wantsPdf = requestedFormat === 'pdf';

      if (
        typeof guestTemplateBinaryBase64 !== 'string' ||
        !guestTemplateBinaryBase64.trim()
      ) {
        if (wantsPdf) {
          const slug =
            String(typedContent.preset || sessionTitle || 'custom-notes')
              .replace(/[^a-zA-Z0-9._-]+/g, '-')
              .slice(0, 60) || 'custom-notes';
          const pdfBuffer = await renderMarkdownToPdfBuffer(
            typedContent.preset || sessionTitle || 'Custom Notes',
            typedContent.markdown || ''
          );
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Disposition', `attachment; filename="${slug}-notes.pdf"`);
          return res.send(pdfBuffer);
        }
        return res.status(404).json({
          error: 'No styled original Word, Excel, or PDF binary is attached to this template.',
        });
      }

      const tplBuffer = Buffer.from(guestTemplateBinaryBase64, 'base64');
      const format = String(sourceFormat || typedContent.sourceFormat || 'docx');
      const displayTitle = String(templateName || typedContent.preset || sessionTitle || 'Template');
      const baseSlug =
        String(originalFileName || typedContent.originalFileName || displayTitle)
          .replace(/\.[^.]+$/, '')
          .replace(/[^a-zA-Z0-9._-]+/g, '-')
          .slice(0, 60) || 'template';

      let outBuffer: Buffer;
      let contentType = 'application/octet-stream';
      let ext = 'bin';

      if (format === 'docx') {
        const filledDocx = await fillWordDocxBuffer(
          tplBuffer,
          typedContent.filledFields || [],
          typedContent.tableAppends
        );
        if (wantsPdf) {
          outBuffer = await renderFilledDocxToPdfBuffer(filledDocx, displayTitle);
          contentType = 'application/pdf';
          ext = 'pdf';
        } else {
          outBuffer = filledDocx;
          contentType =
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
          ext = 'docx';
        }
      } else if (format === 'xlsx') {
        const filledXlsx = await fillExcelXlsxBuffer(
          tplBuffer,
          typedContent.filledFields || []
        );
        if (wantsPdf) {
          outBuffer = await renderFilledXlsxToPdfBuffer(filledXlsx, displayTitle);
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
          tplBuffer,
          typedContent.filledFields || [],
          displayTitle,
          typedContent.markdown || ''
        );
        contentType = 'application/pdf';
        ext = 'pdf';
      } else if (wantsPdf) {
        outBuffer = await renderMarkdownToPdfBuffer(displayTitle, typedContent.markdown || '');
        contentType = 'application/pdf';
        ext = 'pdf';
      } else {
        outBuffer = Buffer.from(typedContent.markdown || '', 'utf-8');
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

  // Floating Quick-Listen: capture short audio clip -> fast 1-3 line answer + on-demand Explain More
  app.post('/api/quick-listen/answer', upload.single('audio'), async (req, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No audio recording received.' });
    }

    try {
      const sttEngine = normalizeSttEngine(req.body?.sttEngine);
      // Disabled Hugging Face Space routing for Quick Listen:
      // const rawSpaceUrl = typeof req.body?.hfSpaceUrl === 'string' ? req.body.hfSpaceUrl.trim() : undefined;

      const result = await answerHeardAudioQuestion(
        file.path,
        file.originalname || 'quick-listen.webm',
        file.mimetype || 'audio/webm',
        { sttEngine }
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
  const activeLiveSessions = new Map<
    string,
    { live: LiveSttSession; sessionId: string; ephemeral: boolean }
  >();

  io.on('connection', (socket) => {
    let joinedSessionId: string | null = null;

    socket.on('session:join', ({ sessionId }: { sessionId: string }) => {
      if (joinedSessionId) {
        socket.leave(joinedSessionId);
      }
      joinedSessionId = sessionId;
      socket.join(sessionId);
    });

    socket.on(
      'capture:start',
      async ({
        sessionId,
        sttEngine: rawSttEngine,
        ephemeral = false,
      }: {
        sessionId: string;
        sttEngine?: SttEngineId;
        ephemeral?: boolean;
      }) => {
        try {
          const existing = activeLiveSessions.get(socket.id);
          if (existing) existing.live.close();

          if (joinedSessionId !== sessionId) {
            if (joinedSessionId) socket.leave(joinedSessionId);
            joinedSessionId = sessionId;
            socket.join(sessionId);
          }

          const detail = ephemeral ? null : await getSessionDetail(sessionId);
          const isEphemeral = Boolean(ephemeral || !detail);
          const sttEngine = normalizeSttEngine(rawSttEngine || detail?.session.sttEngine);

          if (!isEphemeral) {
            await updateSession(sessionId, {
              sourceType: 'live',
              status: 'capturing',
              sttEngine,
            });
          }
          io.to(sessionId).emit('capture:status', { status: 'capturing' });

          const live = createLiveSttSession(
            sessionId,
            async (segment) => {
              if (!isEphemeral) {
                await upsertSegment(segment);
              }
              io.to(sessionId).emit('transcript:segment', segment);
            },
            (errorMessage) => {
              io.to(sessionId).emit('capture:error', { error: errorMessage });
            },
            async (engine) => {
              if (!isEphemeral) {
                await updateSession(sessionId, { transcriptionEngine: engine });
              }
              io.to(sessionId).emit('capture:engine', { engine });
            },
            () => {
              io.to(sessionId).emit('capture:chunk_done', { sessionId });
            },
            { sttEngine }
          );

          activeLiveSessions.set(socket.id, { live, sessionId, ephemeral: isEphemeral });
        } catch (err) {
          socket.emit('capture:error', { error: (err as Error).message });
        }
      }
    );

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
        const entry = activeLiveSessions.get(socket.id);
        if (!entry || !chunk) return;
        entry.live.sendChunk(Buffer.from(chunk), mimeType || 'audio/wav', {
          startOffsetSec,
          overlapSec,
        });
      }
    );

    socket.on('capture:stop', async ({ sessionId }: { sessionId: string }) => {
      const entry = activeLiveSessions.get(socket.id);
      if (entry) {
        activeLiveSessions.delete(socket.id);
        await entry.live.close();
      }
      if (sessionId) {
        if (entry && !entry.ephemeral) {
          await updateSession(sessionId, { status: 'ready' });
        }
        io.to(sessionId).emit('capture:status', { status: 'ready' });
      }
    });

    socket.on('disconnect', async () => {
      const entry = activeLiveSessions.get(socket.id);
      if (entry) {
        activeLiveSessions.delete(socket.id);
        await entry.live.close();
      }
    });
  });

  // Ensure all /api/* middleware errors (including Multer file size limits) return JSON, never HTML
  app.use(
    '/api',
    (
      err: Error & { status?: number; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err?.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Uploaded file exceeds the maximum allowed size.' });
      }
      const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 500;
      return res.status(status).json({ error: err?.message || 'Unexpected server error.' });
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    const distIndex = path.join(distPath, 'index.html');
    if (fs.existsSync(distIndex)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(distIndex);
      });
    } else {
      app.get('/', (_req, res) => {
        res.json({ ok: true, service: 'minutly-backend' });
      });
    }
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Minutly running on 0.0.0.0:${PORT}`);
  });
}

startServer();
