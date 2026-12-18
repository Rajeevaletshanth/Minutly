import React, { useCallback, useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  LogIn,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { CapturePanel } from './components/CapturePanel';
import { TranscriptPane } from './components/TranscriptPane';
import { ArtifactStudio } from './components/ArtifactStudio';
import { SetupGuideView } from './components/SetupGuideView';
import { HomeView } from './components/HomeView';
import { SessionsView } from './components/SessionsView';
import { SettingsView } from './components/SettingsView';
import { AuthModal } from './components/AuthModal';
import { QuickListenDock } from './components/QuickListenDock';
import { getDirectBackendUrl, getSocketUrl, parseJsonSafe } from './lib/api';
import {
  createGuestSession,
  deleteGuestSession,
  getGuestSessionDetail,
  listGuestSessions,
  loadGuestTemplates,
  upsertGuestSessionDetail,
} from './lib/guestStorage';
import {
  // DEFAULT_HF_SPACE_URL,
  type ArtifactType,
  type AuthUserDTO,
  type GeneratedArtifactDTO,
  type InputSourceType,
  type SelectedOutputs,
  type SessionDetailDTO,
  type SessionDTO,
  type SttEngineId,
  type SystemCapabilities,
  type TranscriptSegmentDTO,
} from './types/session';

type TopView = 'home' | 'workspace' | 'sessions' | 'settings' | 'setup';

interface AppToast {
  id: number;
  title: string;
  description?: string;
  variant?: 'success' | 'info';
}

const SETUP_CHEAT_CODE = 'setup2026';

export default function App() {
  const [topView, setTopView] = useState<TopView>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [setupUnlocked, setSetupUnlocked] = useState(false);
  const [toast, setToast] = useState<AppToast | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [sessions, setSessions] = useState<SessionDTO[]>([]);
  const [activeDetail, setActiveDetail] = useState<SessionDetailDTO | null>(null);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUserDTO | null>(null);
  const authUserRef = useRef<AuthUserDTO | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');

  // STT Engine locked to Groq Whisper Large v3 Turbo (HF Space selector commented out)
  const sttEngine: SttEngineId = 'groq-whisper';
  /*
  const [sttEngine, setSttEngine] = useState<SttEngineId>('groq-whisper');
  const [hfSpaceUrl, setHfSpaceUrl] = useState<string>(DEFAULT_HF_SPACE_URL);
  */

  const toastTimerRef = useRef<number | null>(null);
  const cheatBufferRef = useRef<string>('');

  const showToast = useCallback((payload: Omit<AppToast, 'id'>) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    const id = Date.now();
    setToast({ id, ...payload });
    toastTimerRef.current = window.setTimeout(() => {
      setToast((current) => (current?.id === id ? null : current));
    }, 4500);
  }, []);

  // Live capture state
  const [isCapturing, setIsCapturing] = useState(false);
  const [captureMode, setCaptureMode] = useState<'tab' | 'mic' | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [captureElapsedSec, setCaptureElapsedSec] = useState(0);
  const [pendingLiveChunks, setPendingLiveChunks] = useState(0);
  const [displayCaptureBlocked, setDisplayCaptureBlocked] = useState<boolean>(() => {
    try {
      const fp = (document as any).featurePolicy || (document as any).permissionsPolicy;
      if (fp && typeof fp.allowsFeature === 'function') {
        return fp.allowsFeature('display-capture') === false;
      }
    } catch {
      // ignore
    }
    return false;
  });

  // Processing flags
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStage, setUploadStage] = useState<'uploading' | 'transcribing' | null>(null);
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
  const [isParsingManual, setIsParsingManual] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);

  // Timeline -> Transcript sync
  const [highlightedTimeSec, setHighlightedTimeSec] = useState<number | null>(null);

  // Title & session details inline edit
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [isSavingDetails, setIsSavingDetails] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const zeroGainRef = useRef<GainNode | null>(null);
  const flushLiveAudioRef = useRef<((force?: boolean) => void) | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const captureActiveRef = useRef<boolean>(false);
  const uploadXhrRef = useRef<XMLHttpRequest | null>(null);
  const uploadCancelledRef = useRef<boolean>(false);

  const loadCapabilities = useCallback(async () => {
    try {
      const res = await fetch('/api/capabilities', { credentials: 'include' });
      if (res.ok) {
        const data = await parseJsonSafe<SystemCapabilities>(res);
        setCapabilities(data);
      }
    } catch {
      // ignore transient network check error
    }
  }, []);

  const fetchAuthUser = useCallback(async (): Promise<AuthUserDTO | null> => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        const data = await parseJsonSafe<{ user?: AuthUserDTO | null }>(res);
        return data.user || null;
      }
    } catch {
      // ignore transient auth check error
    }
    return null;
  }, []);

  const commitGuestDetail = useCallback((detail: SessionDetailDTO): SessionDetailDTO => {
    const saved = upsertGuestSessionDetail(detail);
    setActiveDetail(saved);
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === saved.session.id);
      const next = exists
        ? prev.map((s) => (s.id === saved.session.id ? saved.session : s))
        : [saved.session, ...prev];
      return [...next].sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
    });
    return saved;
  }, []);

  const loadSessionDetail = useCallback(
    async (sessionId: string, explicitUser?: AuthUserDTO | null) => {
      const effectiveUser =
        explicitUser !== undefined ? explicitUser : authUserRef.current;

      if (!effectiveUser) {
        const localDetail = getGuestSessionDetail(sessionId);
        if (localDetail) {
          setActiveDetail(localDetail);
          setTitleDraft(localDetail.session.title);
          setNotesDraft(localDetail.session.notes || '');
          socketRef.current?.emit('session:join', { sessionId });
        } else {
          setActiveDetail(null);
        }
        setLoadingSession(false);
        return;
      }

      setLoadingSession(true);
      try {
        const res = await fetch(`/api/sessions/${sessionId}`, { credentials: 'include' });
        const data = await parseJsonSafe<SessionDetailDTO & { error?: string }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to load session');
        setActiveDetail(data);
        setTitleDraft(data.session.title);
        setNotesDraft(data.session.notes || '');
        socketRef.current?.emit('session:join', { sessionId });
      } catch (err) {
        setErrorBanner((err as Error).message);
      } finally {
        setLoadingSession(false);
      }
    },
    []
  );

  const refreshSessionList = useCallback(
    async (selectId?: string, explicitUser?: AuthUserDTO | null) => {
      const effectiveUser =
        explicitUser !== undefined ? explicitUser : authUserRef.current;

      if (!effectiveUser) {
        const list = listGuestSessions();
        setSessions(list);
        if (selectId) {
          await loadSessionDetail(selectId, null);
        } else if (list.length > 0) {
          await loadSessionDetail(list[0].id, null);
        } else {
          setActiveDetail(null);
          setLoadingSession(false);
        }
        return;
      }

      try {
        const res = await fetch('/api/sessions', { credentials: 'include' });
        if (res.status === 401) {
          authUserRef.current = null;
          setAuthUser(null);
          const guestList = listGuestSessions();
          setSessions(guestList);
          if (guestList.length > 0) {
            await loadSessionDetail(guestList[0].id, null);
          } else {
            setActiveDetail(null);
            setLoadingSession(false);
          }
          return;
        }
        const data = await parseJsonSafe<{ sessions?: SessionDTO[]; error?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Failed to load sessions');
        }
        const list: SessionDTO[] = data.sessions || [];
        setSessions(list);
        if (selectId) {
          await loadSessionDetail(selectId, effectiveUser);
        } else if (
          list.length > 0 &&
          (!activeDetail || !list.some((s) => s.id === activeDetail.session.id))
        ) {
          await loadSessionDetail(list[0].id, effectiveUser);
        } else if (list.length === 0) {
          setActiveDetail(null);
          setLoadingSession(false);
        } else {
          setLoadingSession(false);
        }
      } catch (err) {
        setErrorBanner((err as Error).message);
        setLoadingSession(false);
      }
    },
    [activeDetail, loadSessionDetail]
  );

  // Initial load & Socket.io connection
  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      loadCapabilities();
      const user = await fetchAuthUser();
      if (!mounted) return;
      authUserRef.current = user;
      setAuthUser(user);
      await refreshSessionList(undefined, user);
    };
    bootstrap();

    const socket = io(getSocketUrl(), {
      transports: ['polling', 'websocket'],
      withCredentials: true,
    });
    socketRef.current = socket;

    socket.on('transcript:segment', (segment: TranscriptSegmentDTO) => {
      setActiveDetail((prev) => {
        if (!prev || prev.session.id !== segment.sessionId) return prev;
        const exists = prev.segments.some((s) => s.id === segment.id);
        if (exists) return prev;
        const nextSegments = [...prev.segments, segment].sort(
          (a, b) => a.orderIndex - b.orderIndex || a.start - b.start
        );
        const nextDetail: SessionDetailDTO = {
          ...prev,
          segments: nextSegments,
        };
        if (!authUserRef.current) {
          upsertGuestSessionDetail(nextDetail);
        }
        return nextDetail;
      });
    });

    socket.on('transcript:segment_updated', (segment: TranscriptSegmentDTO) => {
      setActiveDetail((prev) => {
        if (!prev || prev.session.id !== segment.sessionId) return prev;
        return {
          ...prev,
          segments: prev.segments.map((s) => (s.id === segment.id ? segment : s)),
        };
      });
    });

    socket.on(
      'transcript:segment_deleted',
      ({ sessionId, segmentId }: { sessionId: string; segmentId: string }) => {
        setActiveDetail((prev) => {
          if (!prev || prev.session.id !== sessionId) return prev;
          return {
            ...prev,
            segments: prev.segments.filter((s) => s.id !== segmentId),
          };
        });
      }
    );

    socket.on('transcript:cleared', ({ sessionId }: { sessionId: string }) => {
      setActiveDetail((prev) => {
        if (!prev || prev.session.id !== sessionId) return prev;
        return { ...prev, segments: [] };
      });
    });

    socket.on('session:updated', (updated: SessionDTO) => {
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setActiveDetail((prev) =>
        prev && prev.session.id === updated.id ? { ...prev, session: updated } : prev
      );
    });

    socket.on('capture:engine', ({ engine }: { engine: string }) => {
      setActiveDetail((prev) => {
        if (!prev) return prev;
        const nextDetail: SessionDetailDTO = {
          ...prev,
          session: { ...prev.session, transcriptionEngine: engine },
        };
        if (!authUserRef.current) {
          upsertGuestSessionDetail(nextDetail);
        }
        return nextDetail;
      });
    });

    socket.on('capture:status', ({ status }: { status: SessionDTO['status'] }) => {
      setActiveDetail((prev) => {
        if (!prev) return prev;
        const nextDetail: SessionDetailDTO = {
          ...prev,
          session: { ...prev.session, status },
        };
        if (!authUserRef.current) {
          upsertGuestSessionDetail(nextDetail);
        }
        return nextDetail;
      });
      if (status === 'ready') {
        setPendingLiveChunks(0);
      }
    });

    socket.on('capture:chunk_done', () => {
      setPendingLiveChunks((c) => Math.max(0, c - 1));
    });

    socket.on('capture:error', ({ error }: { error: string }) => {
      setPendingLiveChunks((c) => Math.max(0, c - 1));
      setErrorBanner(error);
    });

    return () => {
      mounted = false;
      socket.disconnect();
    };
  }, []);

  // Silent keyboard cheat code listener ("setup2026") to unlock Setup section with zero visible inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key.length !== 1 || e.key === '\\') return;

      const nextBuffer = (cheatBufferRef.current + e.key.toLowerCase()).slice(
        -SETUP_CHEAT_CODE.length
      );
      cheatBufferRef.current = nextBuffer;

      if (nextBuffer === SETUP_CHEAT_CODE) {
        cheatBufferRef.current = '';
        setSetupUnlocked(true);
        setTopView('setup');
        showToast({
          title: 'Setup & Architecture unlocked',
          description: 'System architecture and deployment guide are now enabled.',
          variant: 'info',
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showToast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const handleCreateSession = async (sourceType: InputSourceType = 'live') => {
    setErrorBanner(null);
    const sourceLabel =
      sourceType === 'upload'
        ? 'Media Session'
        : sourceType === 'manual'
          ? 'Transcript Session'
          : 'Live Session';
    const title = `${sourceLabel} ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

    if (!authUserRef.current) {
      const created = createGuestSession({ title, sourceType, sttEngine });
      setTopView('workspace');
      setSessions(listGuestSessions());
      setActiveDetail(created);
      setTitleDraft(created.session.title);
      setNotesDraft('');
      setLoadingSession(false);
      socketRef.current?.emit('session:join', { sessionId: created.session.id });
      return;
    }

    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          title,
          sourceType,
          provider: 'groq',
          sttEngine,
        }),
      });
      const data = await parseJsonSafe<{ session: SessionDTO; error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Could not create session');
      setTopView('workspace');
      await refreshSessionList(data.session.id);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleOpenWorkspace = async () => {
    setTopView('workspace');
    if (!activeDetail && sessions.length > 0) {
      await loadSessionDetail(sessions[0].id);
    }
  };

  const handleOpenSessionFromList = async (sessionId: string) => {
    setTopView('workspace');
    await loadSessionDetail(sessionId);
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!authUserRef.current) {
      const remaining = deleteGuestSession(sessionId);
      setSessions(remaining);
      if (activeDetail?.session.id === sessionId) {
        setActiveDetail(null);
        if (remaining.length > 0) {
          await loadSessionDetail(remaining[0].id, null);
        }
      }
      return;
    }

    try {
      const res = await fetch(`/api/sessions/${sessionId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) return;
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeDetail?.session.id === sessionId) {
        setActiveDetail(null);
        if (remaining.length > 0) {
          await loadSessionDetail(remaining[0].id);
        }
      }
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const stopLiveCapture = useCallback(() => {
    captureActiveRef.current = false;

    // Flush any remaining buffered speech synchronously BEFORE telling server capture stopped
    if (flushLiveAudioRef.current) {
      try {
        flushLiveAudioRef.current(true);
      } catch {
        // ignore flush error on teardown
      }
      flushLiveAudioRef.current = null;
    }

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (zeroGainRef.current) {
      try {
        zeroGainRef.current.disconnect();
      } catch {
        // ignore
      }
      zeroGainRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (activeDetail) {
      socketRef.current?.emit('capture:stop', { sessionId: activeDetail.session.id });
    }
    setIsCapturing(false);
    setCaptureMode(null);
    setAudioLevel(0);
  }, [activeDetail]);

  const startLiveCapture = async (mode: 'tab' | 'mic') => {
    if (!activeDetail) return;
    setErrorBanner(null);

    try {
      let rawStream: MediaStream;
      if (mode === 'tab') {
        if (!navigator.mediaDevices?.getDisplayMedia) {
          setDisplayCaptureBlocked(true);
          throw new Error(
            'System/tab audio sharing is unavailable in this browser context. Use Capture Microphone or open the app in a standalone tab.'
          );
        }
        rawStream = await navigator.mediaDevices.getDisplayMedia({
          audio: true,
          video: true,
        });
        rawStream.getVideoTracks().forEach((t) => t.stop());
        if (rawStream.getAudioTracks().length === 0) {
          rawStream.getTracks().forEach((t) => t.stop());
          throw new Error(
            'No audio track detected in the shared tab/window. Enable "Share audio" in the browser picker, or use Microphone capture.'
          );
        }
      } else {
        rawStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      const audioStream = new MediaStream(rawStream.getAudioTracks());
      streamRef.current = audioStream;

      const TARGET_SAMPLE_RATE = 16000;
      const PRE_ROLL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.75); // 0.75s pre-roll so word starts never clip
      const OVERLAP_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.8); // 0.8s overlap across forced splits
      const MIN_FLUSH_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 4.0); // 4.0s min before pause flush (protects Groq 10 RPM)
      const MAX_FLUSH_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 9.0); // 9.0s max window (~6.7 RPM max)
      const MIN_FINAL_SAMPLES = Math.round(TARGET_SAMPLE_RATE * 0.25); // flush tail down to 250ms on Stop

      const audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      audioCtxRef.current = audioCtx;
      const sourceSampleRate = audioCtx.sampleRate;

      const source = audioCtx.createMediaStreamSource(audioStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const dataArr = new Uint8Array(analyser.frequencyBinCount);

      const updateLevel = () => {
        analyser.getByteFrequencyData(dataArr);
        const avg = dataArr.reduce((sum, v) => sum + v, 0) / dataArr.length;
        setAudioLevel(Math.min(1, avg / 110));
        animFrameRef.current = requestAnimationFrame(updateLevel);
      };
      updateLevel();

      socketRef.current?.emit('session:join', { sessionId: activeDetail.session.id });
      const isGuestCapture = !authUserRef.current;
      if (isGuestCapture) {
        commitGuestDetail({
          ...activeDetail,
          session: { ...activeDetail.session, sourceType: 'live', status: 'capturing', sttEngine },
        });
      }
      socketRef.current?.emit('capture:start', {
        sessionId: activeDetail.session.id,
        sttEngine,
        ephemeral: isGuestCapture,
      });

      captureActiveRef.current = true;
      const sessionIdForCapture = activeDetail.session.id;
      const captureStartedMs = performance.now();

      const downsampleTo16kInt16 = (input: Float32Array, inRate: number): Int16Array => {
        if (inRate === TARGET_SAMPLE_RATE) {
          const out = new Int16Array(input.length);
          for (let i = 0; i < input.length; i++) {
            const s = Math.max(-1, Math.min(1, input[i]));
            out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
          return out;
        }
        const ratio = inRate / TARGET_SAMPLE_RATE;
        const outLen = Math.max(1, Math.floor(input.length / ratio));
        const out = new Int16Array(outLen);
        let offsetBuffer = 0;
        for (let i = 0; i < outLen; i++) {
          const nextOffsetBuffer = Math.min(input.length, Math.round((i + 1) * ratio));
          let accum = 0;
          let count = 0;
          for (let j = offsetBuffer; j < nextOffsetBuffer; j++) {
            accum += input[j];
            count++;
          }
          const sample = count > 0 ? accum / count : input[Math.min(offsetBuffer, input.length - 1)] || 0;
          const clamped = Math.max(-1, Math.min(1, sample));
          out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
          offsetBuffer = nextOffsetBuffer;
        }
        return out;
      };

      const encodeWav16k = (samples: Int16Array): ArrayBuffer => {
        const buffer = new ArrayBuffer(44 + samples.length * 2);
        const view = new DataView(buffer);
        const writeAscii = (offset: number, str: string) => {
          for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
          }
        };
        writeAscii(0, 'RIFF');
        view.setUint32(4, 36 + samples.length * 2, true);
        writeAscii(8, 'WAVE');
        writeAscii(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); // PCM
        view.setUint16(22, 1, true); // Mono
        view.setUint32(24, TARGET_SAMPLE_RATE, true);
        view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeAscii(36, 'data');
        view.setUint32(40, samples.length * 2, true);
        new Int16Array(buffer, 44).set(samples);
        return buffer;
      };

      let preRoll = new Int16Array(0);
      let activeParts: Int16Array[] = [];
      let activeSampleCount = 0;
      let hasSpeech = false;
      let chunkPeak = 0;
      let noiseFloor = 0.0012;
      let lastSpeechMs = 0;
      let chunkStartOffsetSec = 0;
      let chunkOverlapSec = 0;

      const concatSamples = (parts: Int16Array[], total: number): Int16Array => {
        const merged = new Int16Array(total);
        let offset = 0;
        for (const p of parts) {
          merged.set(p, offset);
          offset += p.length;
        }
        return merged;
      };

      const emitBufferedChunk = (keepOverlap: boolean) => {
        if (activeSampleCount === 0 || !socketRef.current) return;
        const minRequired = keepOverlap ? MIN_FLUSH_SAMPLES : MIN_FINAL_SAMPLES;
        if (activeSampleCount < minRequired) {
          activeParts = [];
          activeSampleCount = 0;
          hasSpeech = false;
          chunkPeak = 0;
          return;
        }
        // Skip near-digital-zero clips so silence doesn't waste free-tier STT quota
        if (chunkPeak < 0.0035 && !keepOverlap) {
          activeParts = [];
          activeSampleCount = 0;
          hasSpeech = false;
          chunkPeak = 0;
          return;
        }

        const fullSamples = concatSamples(activeParts, activeSampleCount);
        const wavBuffer = encodeWav16k(fullSamples);

        setPendingLiveChunks((c) => c + 1);
        socketRef.current.emit('audio:chunk', {
          sessionId: sessionIdForCapture,
          chunk: wavBuffer,
          mimeType: 'audio/wav',
          startOffsetSec: Number(chunkStartOffsetSec.toFixed(2)),
          overlapSec: Number(chunkOverlapSec.toFixed(2)),
        });

        const nowElapsedSec = (performance.now() - captureStartedMs) / 1000;
        if (keepOverlap && fullSamples.length > OVERLAP_SAMPLES) {
          const tail = fullSamples.slice(fullSamples.length - OVERLAP_SAMPLES);
          activeParts = [tail];
          activeSampleCount = tail.length;
          hasSpeech = true;
          chunkOverlapSec = OVERLAP_SAMPLES / TARGET_SAMPLE_RATE;
          chunkStartOffsetSec = Math.max(0, nowElapsedSec - chunkOverlapSec);
          chunkPeak = 0.01;
        } else {
          const tailCount = Math.min(PRE_ROLL_SAMPLES, fullSamples.length);
          preRoll = fullSamples.slice(fullSamples.length - tailCount);
          activeParts = [];
          activeSampleCount = 0;
          hasSpeech = false;
          chunkOverlapSec = 0;
          chunkPeak = 0;
        }
      };

      flushLiveAudioRef.current = (force = false) => {
        if (force) {
          emitBufferedChunk(false);
        }
      };

      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0;
      processorRef.current = processor;
      zeroGainRef.current = zeroGain;

      processor.onaudioprocess = (evt) => {
        if (!captureActiveRef.current) return;
        const input = evt.inputBuffer.getChannelData(0);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < input.length; i++) {
          const v = input[i];
          const abs = v < 0 ? -v : v;
          if (abs > peak) peak = abs;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / input.length);
        const now = performance.now();

        // Adapt noise floor gently during quiet moments while staying sensitive to soft voices
        if (rms < noiseFloor * 1.4) {
          noiseFloor = noiseFloor * 0.92 + rms * 0.08;
        }
        const speechThreshold = Math.max(0.001, Math.min(0.0045, noiseFloor * 2.2));
        const isSpeech = rms > speechThreshold || peak > 0.0065;

        const pcm16 = downsampleTo16kInt16(input, sourceSampleRate);

        if (isSpeech) {
          lastSpeechMs = now;
          if (peak > chunkPeak) chunkPeak = peak;
        }

        if (!hasSpeech) {
          if (isSpeech) {
            hasSpeech = true;
            chunkPeak = Math.max(chunkPeak, peak);
            const preRollSec = preRoll.length / TARGET_SAMPLE_RATE;
            chunkStartOffsetSec = Math.max(0, (now - captureStartedMs) / 1000 - preRollSec);
            chunkOverlapSec = 0;
            if (preRoll.length > 0) {
              activeParts.push(preRoll);
              activeSampleCount += preRoll.length;
              preRoll = new Int16Array(0);
            }
            activeParts.push(pcm16);
            activeSampleCount += pcm16.length;
          } else {
            // Maintain rolling pre-roll buffer while idle
            const combined = new Int16Array(preRoll.length + pcm16.length);
            combined.set(preRoll, 0);
            combined.set(pcm16, preRoll.length);
            preRoll =
              combined.length > PRE_ROLL_SAMPLES
                ? combined.slice(combined.length - PRE_ROLL_SAMPLES)
                : combined;
          }
          return;
        }

        activeParts.push(pcm16);
        activeSampleCount += pcm16.length;

        const silentForMs = now - lastSpeechMs;
        if (activeSampleCount >= MAX_FLUSH_SAMPLES) {
          // Continuous monologue: flush with 0.8s overlap so no boundary word is lost
          emitBufferedChunk(true);
        } else if (activeSampleCount >= MIN_FLUSH_SAMPLES && silentForMs >= 800) {
          // Natural pause after >= 4s of speech: flush cleanly with zero overlap needed
          emitBufferedChunk(false);
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);

      audioStream.getAudioTracks()[0].onended = () => {
        stopLiveCapture();
      };

      setCaptureElapsedSec(0);
      timerRef.current = window.setInterval(() => {
        setCaptureElapsedSec((s) => s + 1);
      }, 1000);
      setCaptureMode(mode);
      setIsCapturing(true);
    } catch (err) {
      const msg = (err as Error).message || 'Could not start audio capture.';
      if (msg.includes('display-capture') || msg.includes('permissions policy')) {
        setDisplayCaptureBlocked(true);
        setErrorBanner(
          'Tab/system audio capture is disallowed inside this embedded preview iframe. Use Capture Microphone, or open Minutly in a standalone browser tab.'
        );
      } else {
        setErrorBanner(msg);
      }
      stopLiveCapture();
    }
  };

  const handleCancelUpload = useCallback(() => {
    uploadCancelledRef.current = true;
    if (uploadXhrRef.current) {
      uploadXhrRef.current.abort();
      uploadXhrRef.current = null;
    }
    setIsUploading(false);
    setUploadProgress(0);
    setUploadStage(null);
    setUploadingFileName(null);
    showToast({
      title: 'Upload cancelled',
      description: 'Media upload was stopped before completion.',
      variant: 'info',
    });
  }, [showToast]);

  const handleUploadMedia = async (file: File) => {
    if (!activeDetail) return;
    setErrorBanner(null);
    uploadCancelledRef.current = false;
    setIsUploading(true);
    setUploadProgress(0);
    setUploadStage('uploading');
    setUploadingFileName(file.name);

    const isAuthenticated = Boolean(authUserRef.current);

    try {
      const directBase = getDirectBackendUrl();
      let directBearer: string | null = null;
      if (directBase && isAuthenticated) {
        try {
          const tokRes = await fetch('/api/auth/direct-token', { credentials: 'include' });
          if (tokRes.ok) {
            const tokData = await parseJsonSafe<{ token?: string | null }>(tokRes);
            directBearer = tokData.token || null;
          }
        } catch {
          // proceed cleanly without direct bearer if not required
        }
      }

      const formData = new FormData();
      formData.append('media', file);
      formData.append('sttEngine', sttEngine);
      formData.append('sessionId', activeDetail.session.id);

      const uploadUrl = isAuthenticated
        ? `${directBase}/api/sessions/${activeDetail.session.id}/upload`
        : `${directBase}/api/guest/upload`;

      const data = await new Promise<{
        session?: SessionDTO;
        segments: TranscriptSegmentDTO[];
        engine?: string;
        mediaMeta?: SessionDTO['mediaMeta'];
      } | null>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        uploadXhrRef.current = xhr;
        xhr.withCredentials = true;
        xhr.open('POST', uploadUrl);
        if (directBearer) {
          xhr.setRequestHeader('Authorization', `Bearer ${directBearer}`);
        }

        xhr.upload.onprogress = (evt) => {
          if (uploadCancelledRef.current) return;
          if (evt.lengthComputable && evt.total > 0) {
            const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
            setUploadProgress(pct);
            if (pct >= 100) {
              setUploadStage('transcribing');
            }
          }
        };

        xhr.upload.onload = () => {
          if (uploadCancelledRef.current) return;
          setUploadProgress(100);
          setUploadStage('transcribing');
        };

        xhr.onload = () => {
          uploadXhrRef.current = null;
          if (uploadCancelledRef.current) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.error || `Media transcription failed (HTTP ${xhr.status})`));
            }
          } catch {
            const snippet = (xhr.responseText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            reject(
              new Error(
                `Upload failed (HTTP ${xhr.status || 500}): ${snippet || 'Non-JSON response from backend'}`
              )
            );
          }
        };

        xhr.onabort = () => {
          uploadXhrRef.current = null;
          resolve(null);
        };

        xhr.onerror = () => {
          uploadXhrRef.current = null;
          if (uploadCancelledRef.current) {
            resolve(null);
          } else {
            reject(new Error('Network error while uploading media file to the backend.'));
          }
        };

        xhr.send(formData);
      });

      if (!data || uploadCancelledRef.current) {
        return;
      }

      if (isAuthenticated && data.session) {
        setActiveDetail((prev) =>
          prev
            ? {
                ...prev,
                session: data.session!,
                segments: data.segments,
              }
            : prev
        );
        setSessions((prev) =>
          prev.map((s) => (s.id === data.session!.id ? data.session! : s))
        );
      } else {
        commitGuestDetail({
          ...activeDetail,
          session: {
            ...activeDetail.session,
            sourceType: 'upload',
            status: 'ready',
            transcriptionEngine: data.engine || activeDetail.session.transcriptionEngine,
            mediaMeta: data.mediaMeta || {
              filename: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
            },
          },
          segments: data.segments,
        });
      }
    } catch (err) {
      if (!uploadCancelledRef.current) {
        setErrorBanner((err as Error).message);
      }
    } finally {
      uploadXhrRef.current = null;
      setIsUploading(false);
      setUploadProgress(0);
      setUploadStage(null);
      setUploadingFileName(null);
    }
  };

  const handleSubmitManualTranscript = async (text: string, formatHint?: string) => {
    if (!activeDetail) return;
    setErrorBanner(null);
    setIsParsingManual(true);
    try {
      if (!authUserRef.current) {
        const res = await fetch('/api/guest/manual-transcript', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            formatHint,
            sessionId: activeDetail.session.id,
          }),
        });
        const data = await parseJsonSafe<{
          segments: TranscriptSegmentDTO[];
          detectedSpeakers?: Record<string, string>;
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Failed to parse transcript');

        const mergedSpeakerMap = {
          ...(data.detectedSpeakers || {}),
          ...activeDetail.session.speakerMap,
        };
        const mergedParticipants = Array.from(
          new Set(
            [...activeDetail.session.participants, ...Object.values(mergedSpeakerMap)].filter(
              Boolean
            )
          )
        );
        commitGuestDetail({
          ...activeDetail,
          session: {
            ...activeDetail.session,
            sourceType: 'manual',
            status: 'ready',
            speakerMap: mergedSpeakerMap,
            participants: mergedParticipants,
            transcriptionEngine: 'manual-transcript-parser',
          },
          segments: data.segments,
        });
        return;
      }

      const res = await fetch(
        `/api/sessions/${activeDetail.session.id}/manual-transcript`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ text, formatHint }),
        }
      );
      const data = await parseJsonSafe<{
        session: SessionDTO;
        segments: TranscriptSegmentDTO[];
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error || 'Failed to parse transcript');
      setActiveDetail((prev) =>
        prev
          ? {
              ...prev,
              session: data.session,
              segments: data.segments,
            }
          : prev
      );
      setSessions((prev) =>
        prev.map((s) => (s.id === data.session.id ? data.session : s))
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setIsParsingManual(false);
    }
  };

  const handleUpdateSessionPatch = async (patch: Partial<SessionDTO>) => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      commitGuestDetail({
        ...activeDetail,
        session: {
          ...activeDetail.session,
          ...patch,
          id: activeDetail.session.id,
        },
      });
      return;
    }

    const res = await fetch(`/api/sessions/${activeDetail.session.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const { session } = await parseJsonSafe<{ session: SessionDTO }>(res);
      setActiveDetail((prev) => (prev ? { ...prev, session } : prev));
      setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
    }
  };

  /*
  // Disabled Hugging Face STT & Space URL handlers (always uses Groq Whisper Large v3 Turbo)
  const handleChangeSttEngine = (nextEngine: SttEngineId) => { ... };
  const handleChangeHfSpaceUrl = (nextUrl: string) => { ... };
  */

  const handleOpenAuthModal = (mode: 'login' | 'register' = 'login') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  };

  const handleAuthenticatedUser = async (
    user: AuthUserDTO,
    authMode: 'login' | 'register' | 'google'
  ) => {
    authUserRef.current = user;
    setAuthUser(user);
    setActiveDetail(null);
    await refreshSessionList(undefined, user);
    showToast({
      title:
        authMode === 'register'
          ? 'Account created'
          : authMode === 'google'
            ? 'Signed in with Google'
            : 'Signed in',
      description: `Welcome${user.name ? `, ${user.name}` : ''}. Your account is synced.`,
      variant: 'success',
    });
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      authUserRef.current = null;
      setAuthUser(null);
      setActiveDetail(null);
      await refreshSessionList(undefined, null);
      showToast({
        title: 'Signed out',
        description: 'Switched to browser local storage for guest sessions.',
        variant: 'info',
      });
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleRenameSessionById = async (sessionId: string, title: string) => {
    const clean = title.trim();
    if (!clean) return;

    if (!authUserRef.current) {
      const target = getGuestSessionDetail(sessionId);
      if (!target) return;
      const saved = upsertGuestSessionDetail({
        ...target,
        session: { ...target.session, title: clean },
      });
      setSessions(listGuestSessions());
      if (activeDetail?.session.id === sessionId) {
        setActiveDetail(saved);
        setTitleDraft(saved.session.title);
      }
      showToast({
        title: 'Session renamed',
        description: `Updated session title to "${saved.session.title}".`,
        variant: 'success',
      });
      return;
    }

    const res = await fetch(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ title: clean }),
    });
    if (res.ok) {
      const { session } = await parseJsonSafe<{ session: SessionDTO }>(res);
      setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
      setActiveDetail((prev) =>
        prev && prev.session.id === session.id ? { ...prev, session } : prev
      );
      if (activeDetail?.session.id === sessionId) {
        setTitleDraft(session.title);
      }
      showToast({
        title: 'Session renamed',
        description: `Updated session title to "${session.title}".`,
        variant: 'success',
      });
    }
  };

  const handleSaveSessionDetails = async () => {
    if (!activeDetail) return;
    setIsSavingDetails(true);
    try {
      const nextTitle = titleDraft.trim() || activeDetail.session.title;
      const nextNotes = notesDraft.trim();

      if (!authUserRef.current) {
        const saved = commitGuestDetail({
          ...activeDetail,
          session: {
            ...activeDetail.session,
            title: nextTitle,
            notes: nextNotes,
          },
        });
        setTitleDraft(saved.session.title);
        setNotesDraft(saved.session.notes || '');
        showToast({
          title: 'Session details saved',
          description: `"${saved.session.title}" saved to your browser local storage.`,
          variant: 'success',
        });
        return;
      }

      const res = await fetch(`/api/sessions/${activeDetail.session.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          title: nextTitle,
          notes: nextNotes,
          participants: activeDetail.session.participants,
          speakerMap: activeDetail.session.speakerMap,
          selectedOutputs: activeDetail.session.selectedOutputs,
          customPreset: activeDetail.session.customPreset,
          customPrompt: activeDetail.session.customPrompt,
        }),
      });
      const payload = await parseJsonSafe<{ session: SessionDTO; error?: string }>(res);
      if (!res.ok) throw new Error(payload.error || 'Could not save session details');
      const { session } = payload;
      setActiveDetail((prev) => (prev ? { ...prev, session } : prev));
      setSessions((prev) => prev.map((s) => (s.id === session.id ? session : s)));
      setTitleDraft(session.title);
      setNotesDraft(session.notes || '');
      showToast({
        title: 'Session details saved',
        description: `"${session.title}" and all session metadata are saved to your account database.`,
        variant: 'success',
      });
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setIsSavingDetails(false);
    }
  };

  const handleRenameSpeaker = async (speakerId: string, displayName: string) => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      const nextMap = { ...activeDetail.session.speakerMap };
      if (displayName.trim()) {
        nextMap[speakerId] = displayName.trim();
      } else {
        delete nextMap[speakerId];
      }
      const participants = Array.from(
        new Set([...activeDetail.session.participants, ...Object.values(nextMap)].filter(Boolean))
      );
      commitGuestDetail({
        ...activeDetail,
        session: { ...activeDetail.session, speakerMap: nextMap, participants },
      });
      return;
    }

    const res = await fetch(`/api/sessions/${activeDetail.session.id}/speakers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ speakerId, displayName }),
    });
    if (res.ok) {
      const { session } = await parseJsonSafe<{ session: SessionDTO }>(res);
      setActiveDetail((prev) => (prev ? { ...prev, session } : prev));
    }
  };

  const handleClearSpeakerMap = async () => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      commitGuestDetail({
        ...activeDetail,
        session: { ...activeDetail.session, speakerMap: {} },
      });
      showToast({
        title: 'Speaker map cleared',
        description: 'All speaker name mappings for this session have been reset.',
        variant: 'info',
      });
      return;
    }

    const res = await fetch(`/api/sessions/${activeDetail.session.id}/speakers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ clearAll: true }),
    });
    if (res.ok) {
      const { session } = await parseJsonSafe<{ session: SessionDTO }>(res);
      setActiveDetail((prev) => (prev ? { ...prev, session } : prev));
      showToast({
        title: 'Speaker map cleared',
        description: 'All speaker name mappings for this session have been reset.',
        variant: 'info',
      });
    }
  };

  const handleUpdateSegment = async (
    segmentId: string,
    patch: Partial<TranscriptSegmentDTO>
  ) => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      commitGuestDetail({
        ...activeDetail,
        segments: activeDetail.segments.map((s) =>
          s.id === segmentId ? { ...s, ...patch, id: segmentId, sessionId: activeDetail.session.id } : s
        ),
      });
      return;
    }

    const res = await fetch(
      `/api/sessions/${activeDetail.session.id}/segments/${segmentId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(patch),
      }
    );
    if (res.ok) {
      const { segment } = await parseJsonSafe<{ segment: TranscriptSegmentDTO }>(res);
      setActiveDetail((prev) =>
        prev
          ? {
              ...prev,
              segments: prev.segments.map((s) => (s.id === segment.id ? segment : s)),
            }
          : prev
      );
    }
  };

  const handleDeleteSegment = async (segmentId: string) => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      commitGuestDetail({
        ...activeDetail,
        segments: activeDetail.segments.filter((s) => s.id !== segmentId),
      });
      return;
    }

    const res = await fetch(
      `/api/sessions/${activeDetail.session.id}/segments/${segmentId}`,
      { method: 'DELETE', credentials: 'include' }
    );
    if (res.ok) {
      setActiveDetail((prev) =>
        prev
          ? {
              ...prev,
              segments: prev.segments.filter((s) => s.id !== segmentId),
            }
          : prev
      );
    }
  };

  const handleClearSegments = async () => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      commitGuestDetail({
        ...activeDetail,
        segments: [],
      });
      showToast({
        title: 'Transcript cleared',
        description: 'All transcript lines were removed from this session.',
        variant: 'info',
      });
      return;
    }

    const res = await fetch(`/api/sessions/${activeDetail.session.id}/segments`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      setActiveDetail((prev) => (prev ? { ...prev, segments: [] } : prev));
      showToast({
        title: 'Transcript cleared',
        description: 'All transcript lines were removed from this session.',
        variant: 'info',
      });
    }
  };

  const handleAddSegment = async (
    speakerId: string,
    text: string,
    startSec?: number
  ) => {
    if (!activeDetail) return;
    const defaultStart =
      activeDetail.segments.length > 0
        ? activeDetail.segments[activeDetail.segments.length - 1].end + 1
        : 0;
    const start = typeof startSec === 'number' ? Math.max(0, startSec) : defaultStart;

    if (!authUserRef.current) {
      const seg: TranscriptSegmentDTO = {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `seg-${Date.now()}`,
        sessionId: activeDetail.session.id,
        speakerId,
        start,
        end: start + 6,
        text,
        isFinal: true,
        orderIndex: activeDetail.segments.length,
      };
      commitGuestDetail({
        ...activeDetail,
        segments: [...activeDetail.segments, seg],
      });
      return;
    }

    const res = await fetch(`/api/sessions/${activeDetail.session.id}/segments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        speakerId,
        start,
        end: start + 6,
        text,
      }),
    });
    if (res.ok) {
      const { segment } = await parseJsonSafe<{ segment: TranscriptSegmentDTO }>(res);
      setActiveDetail((prev) =>
        prev && !prev.segments.some((s) => s.id === segment.id)
          ? { ...prev, segments: [...prev.segments, segment] }
          : prev
      );
    }
  };

  const handleGenerate = async (
    outputs: SelectedOutputs,
    customPreset: string,
    customPrompt: string,
    customTemplateContent?: string,
    customTemplateName?: string
  ) => {
    if (!activeDetail) return;
    setErrorBanner(null);
    setIsGenerating(true);
    try {
      if (!authUserRef.current) {
        const guestTpl = outputs.custom
          ? loadGuestTemplates().find((t) => t.id === customPreset)
          : undefined;

        const updatedSession: SessionDTO = {
          ...activeDetail.session,
          selectedOutputs: outputs,
          provider: 'groq',
          customPrompt,
          customPreset,
        };

        const res = await fetch(`${getDirectBackendUrl()}/api/guest/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session: updatedSession,
            segments: activeDetail.segments,
            outputs,
            customPreset,
            customPrompt,
            customTemplateContent: customTemplateContent || guestTpl?.templateContent,
            customTemplateName: customTemplateName || guestTpl?.name,
            guestTemplateBinaryBase64: guestTpl?.guestBinaryBase64,
            guestTemplateSourceFormat: guestTpl?.sourceFormat,
            guestTemplateOriginalFileName: guestTpl?.originalFileName,
          }),
        });
        const data = await parseJsonSafe<{
          artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>;
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'AI synthesis failed');

        commitGuestDetail({
          ...activeDetail,
          session: updatedSession,
          artifacts: { ...activeDetail.artifacts, ...data.artifacts },
        });
        return;
      }

      const res = await fetch(`/api/sessions/${activeDetail.session.id}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          outputs,
          customPreset,
          customPrompt,
          customTemplateContent,
          customTemplateName,
        }),
      });
      const data = await parseJsonSafe<{
        artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error || 'AI synthesis failed');
      setActiveDetail((prev) =>
        prev
          ? {
              ...prev,
              artifacts: { ...prev.artifacts, ...data.artifacts },
            }
          : prev
      );
    } catch (err) {
      setErrorBanner((err as Error).message);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSaveArtifact = async (
    type: ArtifactType,
    content: GeneratedArtifactDTO['content']
  ) => {
    if (!activeDetail) return;
    if (!authUserRef.current) {
      const artifact: GeneratedArtifactDTO = {
        id: `${activeDetail.session.id}-art-${type}`,
        sessionId: activeDetail.session.id,
        type,
        providerUsed: 'groq',
        content,
        updatedAt: new Date().toISOString(),
      };
      commitGuestDetail({
        ...activeDetail,
        artifacts: { ...activeDetail.artifacts, [type]: artifact },
      });
      return;
    }

    const res = await fetch(
      `/api/sessions/${activeDetail.session.id}/artifacts/${type}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ content }),
      }
    );
    if (res.ok) {
      const { artifact } = await parseJsonSafe<{ artifact: GeneratedArtifactDTO }>(res);
      setActiveDetail((prev) =>
        prev
          ? {
              ...prev,
              artifacts: { ...prev.artifacts, [type]: artifact },
            }
          : prev
      );
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      {/* Top Bar Contract: 3 zones + responsive mobile hamburger menu */}
      <header className="bg-white border-b border-[#E2E8F0] px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8 shrink-0 no-print relative z-30">
        <a
          href="#home"
          onClick={(e) => {
            e.preventDefault();
            setTopView('home');
            setMobileMenuOpen(false);
          }}
          aria-label="Minutly Home"
          className="h-9 w-[104px] sm:w-[124px] overflow-hidden flex items-center justify-center shrink-0"
        >
          <img
            src="/assets/aistudio/Gemini_Generated_Image_x9hpl3x9hpl3x9hp_ae7e73c1.jpeg"
            alt="Minutly"
            className="w-[124px] sm:w-[144px] max-w-none h-auto shrink-0 mix-blend-multiply"
          />
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#475569]">
          <button
            type="button"
            onClick={() => setTopView('home')}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] cursor-pointer ${
              topView === 'home'
                ? 'text-[#0F172A] underline underline-offset-8 decoration-[#1D4ED8] decoration-2'
                : ''
            }`}
          >
            Home
          </button>
          <button
            type="button"
            onClick={handleOpenWorkspace}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] cursor-pointer ${
              topView === 'workspace'
                ? 'text-[#0F172A] underline underline-offset-8 decoration-[#1D4ED8] decoration-2'
                : ''
            }`}
          >
            Workspace
          </button>
          <button
            type="button"
            onClick={() => setTopView('sessions')}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] cursor-pointer ${
              topView === 'sessions'
                ? 'text-[#0F172A] underline underline-offset-8 decoration-[#1D4ED8] decoration-2'
                : ''
            }`}
          >
            Sessions
          </button>
          <button
            type="button"
            onClick={() => setTopView('settings')}
            className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] cursor-pointer ${
              topView === 'settings'
                ? 'text-[#0F172A] underline underline-offset-8 decoration-[#1D4ED8] decoration-2'
                : ''
            }`}
          >
            Settings
          </button>
          {setupUnlocked && (
            <button
              type="button"
              onClick={() => setTopView('setup')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0F172A] cursor-pointer ${
                topView === 'setup'
                  ? 'text-[#0F172A] underline underline-offset-8 decoration-[#1D4ED8] decoration-2'
                  : ''
              }`}
            >
              Setup
            </button>
          )}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {authUser ? (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setTopView('settings');
              }}
              title={`Signed in as ${authUser.email}`}
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-xs font-medium text-[#0F172A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {authUser.avatarUrl ? (
                <img
                  src={authUser.avatarUrl}
                  alt={authUser.name}
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full object-cover shrink-0"
                />
              ) : (
                <span className="w-5 h-5 rounded-full bg-[#1D4ED8] text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                  {authUser.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="max-w-[110px] truncate">{authUser.name}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                handleOpenAuthModal('login');
              }}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              handleCreateSession('live');
            }}
            className="px-3.5 sm:px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="sm:hidden">New</span>
            <span className="hidden sm:inline">New Session</span>
          </button>

          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="md:hidden w-9 h-9 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#F8FAFC] flex items-center justify-center shrink-0 cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Mobile Hamburger Navigation Drawer */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.nav
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            aria-label="Mobile navigation"
            className="md:hidden bg-white border-b border-[#E2E8F0] px-4 py-3 space-y-1 shadow-sm no-print z-20"
          >
            <button
              type="button"
              onClick={() => {
                setTopView('home');
                setMobileMenuOpen(false);
              }}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                topView === 'home'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                handleOpenWorkspace();
              }}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                topView === 'workspace'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
              }`}
            >
              Workspace
            </button>
            <button
              type="button"
              onClick={() => {
                setTopView('sessions');
                setMobileMenuOpen(false);
              }}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                topView === 'sessions'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
              }`}
            >
              Sessions
            </button>
            <button
              type="button"
              onClick={() => {
                setTopView('settings');
                setMobileMenuOpen(false);
              }}
              className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                topView === 'settings'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
              }`}
            >
              Settings
            </button>
            {!authUser && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleOpenAuthModal('login');
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors cursor-pointer"
              >
                Sign In / Create Account
              </button>
            )}
            {setupUnlocked && (
              <button
                type="button"
                onClick={() => {
                  setTopView('setup');
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                  topView === 'setup'
                    ? 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                Setup
              </button>
            )}
          </motion.nav>
        )}
      </AnimatePresence>

      {/* Error Notice */}
      {errorBanner && (
        <div className="bg-[#FEF2F2] border-b border-[#FECACA] px-4 sm:px-6 py-2.5 flex items-center justify-between gap-4 text-xs text-[#991B1B] no-print">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#DC2626] mt-0.5" />
            <span className="break-words leading-relaxed">{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="font-medium underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {topView === 'sessions' ? (
        <main className="flex-1">
          <SessionsView
            sessions={sessions}
            activeSessionId={activeDetail?.session.id}
            onOpenSession={handleOpenSessionFromList}
            onCreateSession={() => handleCreateSession('live')}
            onRenameSession={handleRenameSessionById}
            onDeleteSession={handleDeleteSession}
          />
        </main>
      ) : topView === 'settings' ? (
        <main className="flex-1">
          <SettingsView
            user={authUser}
            capabilities={capabilities}
            onOpenAuthModal={handleOpenAuthModal}
            onLogout={handleLogout}
            onShowToast={showToast}
          />
        </main>
      ) : topView === 'setup' && setupUnlocked ? (
        <main className="flex-1">
          <SetupGuideView capabilities={capabilities} />
        </main>
      ) : topView === 'home' || (topView === 'setup' && !setupUnlocked) ? (
        <main className="flex-1">
          <HomeView
            onStartSession={(sourceType) => handleCreateSession(sourceType || 'live')}
            onOpenWorkspace={handleOpenWorkspace}
            onOpenSetup={() => setTopView('setup')}
            hasExistingSessions={sessions.length > 0}
            setupUnlocked={setupUnlocked}
            onShowToast={showToast}
          />
        </main>
      ) : (
        <div className="flex-1 flex min-h-0 relative">
          {/* Responsive Session Library Sidebar (Drawer on mobile/tablet, docked on lg+) */}
          {sidebarOpen && (
            <>
              <div
                onClick={() => setSidebarOpen(false)}
                className="fixed inset-0 bg-[#0F172A]/35 z-40 lg:hidden no-print"
                aria-hidden="true"
              />
              <aside className="fixed inset-y-0 left-0 z-50 w-72 lg:static lg:z-auto lg:w-64 bg-white border-r border-[#E2E8F0] flex flex-col shrink-0 no-print shadow-xl lg:shadow-none">
                <div className="px-4 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#0F172A]">
                    Session History
                  </span>
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(false)}
                    title="Collapse sidebar"
                    className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    <PanelLeftClose className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
                  {sessions.length === 0 ? (
                    <div className="p-4 text-xs text-[#64748B]">
                      No sessions yet. Click New Session to start.
                    </div>
                  ) : (
                    sessions.map((s) => {
                      const isActive = activeDetail?.session.id === s.id;
                      return (
                        <div
                          key={s.id}
                          className={`px-4 py-3 flex items-start justify-between gap-2 cursor-pointer transition-colors ${
                            isActive ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                          }`}
                          onClick={() => {
                            loadSessionDetail(s.id);
                            if (window.innerWidth < 1024) setSidebarOpen(false);
                          }}
                        >
                          <div className="min-w-0 space-y-1">
                            <div
                              className={`text-xs font-medium truncate ${
                                isActive ? 'text-[#1D4ED8]' : 'text-[#0F172A]'
                              }`}
                            >
                              {s.title}
                            </div>
                            <div className="text-[11px] text-[#64748B] flex items-center gap-1.5">
                              <span>{s.sourceType}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {new Date(s.updatedAt).toLocaleDateString()}
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            aria-label={`Delete ${s.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSession(s.id);
                            }}
                            className="text-[#94A3B8] hover:text-[#DC2626] p-1 shrink-0 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </aside>
            </>
          )}

          {/* Main Studio Canvas */}
          <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-5 overflow-y-auto">
            {loadingSession ? (
              <div className="max-w-4xl space-y-4 animate-pulse">
                <div className="h-7 bg-[#E2E8F0] rounded w-72" />
                <div className="h-36 bg-white border border-[#E2E8F0] rounded-xl" />
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                  <div className="h-96 bg-white border border-[#E2E8F0] rounded-xl" />
                  <div className="h-96 bg-white border border-[#E2E8F0] rounded-xl" />
                </div>
              </div>
            ) : !activeDetail ? (
              <div className="max-w-xl mx-auto my-16 bg-white border border-[#E2E8F0] rounded-[28px] p-8 text-center space-y-4 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.08)]">
                <h1 className="text-xl font-bold tracking-tight text-[#0F172A]">
                  Create your first intelligence session
                </h1>
                <p className="text-sm text-[#475569] leading-relaxed">
                  Capture live tab or microphone audio from Google Meet, Zoom, or Teams, upload
                  lecture or meeting recordings, or import existing transcripts.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => handleCreateSession('live')}
                    className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors cursor-pointer"
                  >
                    Capture Live Call
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCreateSession('upload')}
                    className="px-4 py-2.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                  >
                    Upload Audio or Video
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCreateSession('manual')}
                    className="px-4 py-2.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                  >
                    Import Transcript
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Session Header & Details Bar */}
                <div className="space-y-3 no-print">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {!sidebarOpen && (
                        <button
                          type="button"
                          onClick={() => setSidebarOpen(true)}
                          title="Show session history"
                          className="p-2 bg-white border border-[#E2E8F0] rounded-full text-[#475569] hover:text-[#0F172A] shrink-0 cursor-pointer"
                        >
                          <PanelLeftOpen className="w-4 h-4" />
                        </button>
                      )}

                      {editingTitle ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            setEditingTitle(false);
                            if (titleDraft.trim()) {
                              handleRenameSessionById(activeDetail.session.id, titleDraft.trim());
                            }
                          }}
                          className="flex items-center gap-1.5 flex-1 max-w-md"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            onBlur={() => {
                              setEditingTitle(false);
                              if (
                                titleDraft.trim() &&
                                titleDraft.trim() !== activeDetail.session.title
                              ) {
                                handleRenameSessionById(
                                  activeDetail.session.id,
                                  titleDraft.trim()
                                );
                              }
                            }}
                            className="flex-1 min-w-0 text-base sm:text-xl font-bold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                          />
                        </form>
                      ) : (
                        <div className="flex items-center gap-2 min-w-0">
                          <h1
                            onClick={() => setEditingTitle(true)}
                            title="Click to rename session"
                            className="text-lg sm:text-xl font-bold text-[#0F172A] truncate cursor-pointer hover:text-[#1D4ED8] transition-colors"
                          >
                            {activeDetail.session.title}
                          </h1>
                          <button
                            type="button"
                            onClick={() => setEditingTitle(true)}
                            aria-label="Rename session"
                            className="p-1.5 rounded-full bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] shrink-0 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <div className="text-xs text-[#475569] hidden sm:flex items-center gap-2">
                        <span>
                          {!authUser
                            ? 'Browser Local Storage'
                            : capabilities?.mongoConnected
                              ? 'MongoDB'
                              : 'Account Store'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Groq STT & GPT-OSS AI</span>
                      </div>
                      <button
                        type="button"
                        disabled={isSavingDetails}
                        onClick={handleSaveSessionDetails}
                        className="px-3.5 py-1.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {isSavingDetails ? 'Saving...' : 'Save Session'}
                      </button>
                    </div>
                  </div>

                  {/* Compact Session Details / Context Field */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-white border border-[#E2E8F0] rounded-2xl px-4 py-2.5">
                    <label
                      htmlFor="session-context-notes"
                      className="text-xs font-medium text-[#475569] whitespace-nowrap shrink-0"
                    >
                      Session Details:
                    </label>
                    <input
                      id="session-context-notes"
                      type="text"
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      onBlur={() => {
                        if (notesDraft.trim() !== (activeDetail.session.notes || '')) {
                          handleUpdateSessionPatch({ notes: notesDraft.trim() });
                        }
                      }}
                      placeholder="Add meeting agenda, course name, organizer, or context..."
                      className="flex-1 min-w-0 text-xs text-[#0F172A] placeholder:text-[#94A3B8] bg-transparent focus:outline-none"
                    />
                  </div>
                </div>

                {/* Capture / Upload / Import Bar */}
                <div className="no-print">
                  <CapturePanel
                    session={activeDetail.session}
                    isCapturing={isCapturing}
                    onStartLiveCapture={startLiveCapture}
                    onStopLiveCapture={stopLiveCapture}
                    audioLevel={audioLevel}
                    captureElapsedSec={captureElapsedSec}
                    captureMode={captureMode}
                    displayCaptureBlocked={displayCaptureBlocked}
                    onUploadMedia={handleUploadMedia}
                    onCancelUpload={handleCancelUpload}
                    isUploading={isUploading}
                    uploadProgress={uploadProgress}
                    uploadStage={uploadStage}
                    uploadingFileName={uploadingFileName}
                    onSubmitManualTranscript={handleSubmitManualTranscript}
                    isParsingManual={isParsingManual}
                    onUpdateParticipants={(participants) =>
                      handleUpdateSessionPatch({ participants })
                    }
                    onUpdateSourceTab={(tab: InputSourceType) =>
                      handleUpdateSessionPatch({ sourceType: tab })
                    }
                  />
                </div>

                {/* Split Studio Workspace */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                  <div className="xl:col-span-5 no-print">
                    <TranscriptPane
                      session={activeDetail.session}
                      segments={activeDetail.segments}
                      highlightedTimeSec={highlightedTimeSec}
                      isCapturing={isCapturing}
                      isLiveTranscribing={pendingLiveChunks > 0}
                      audioLevel={audioLevel}
                      captureElapsedSec={captureElapsedSec}
                      onShowToast={showToast}
                      onRenameSpeaker={handleRenameSpeaker}
                      onClearSpeakerMap={handleClearSpeakerMap}
                      onUpdateSegment={handleUpdateSegment}
                      onDeleteSegment={handleDeleteSegment}
                      onClearSegments={handleClearSegments}
                      onAddSegment={handleAddSegment}
                    />
                  </div>

                  <div className="xl:col-span-7 print-full">
                    <ArtifactStudio
                      session={activeDetail.session}
                      segments={activeDetail.segments}
                      artifacts={activeDetail.artifacts}
                      capabilities={capabilities}
                      isAuthenticated={Boolean(authUser)}
                      authUserId={authUser?.id}
                      isGenerating={isGenerating}
                      onUpdateOutputsConfig={(patch) => handleUpdateSessionPatch(patch)}
                      onGenerate={handleGenerate}
                      onSaveArtifact={handleSaveArtifact}
                      onJumpToTimestamp={(sec) => {
                        setHighlightedTimeSec(null);
                        requestAnimationFrame(() => setHighlightedTimeSec(sec));
                      }}
                      onShowToast={showToast}
                    />
                  </div>
                </div>
              </>
            )}
          </main>
        </div>
      )}

      {/* Persistent Floating Quick-Listen & Instant Answer Hover Dock */}
      <QuickListenDock
        displayCaptureBlocked={displayCaptureBlocked}
        onShowToast={showToast}
      />

      {/* User Login & Sign-Up Modal (Google OAuth + Email Login) */}
      <AuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticatedUser}
      />

      {/* Editorial Floating Toast Notification */}
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.96 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="fixed top-16 right-6 z-50 max-w-sm w-[calc(100vw-3rem)] bg-[#0F172A] text-white border border-white/10 rounded-2xl p-4 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.42)] flex items-start gap-3 no-print"
          >
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                toast.variant === 'info'
                  ? 'bg-[#1D4ED8]/20 text-[#60A5FA]'
                  : 'bg-[#16A34A]/20 text-[#4ADE80]'
              }`}
            >
              {toast.variant === 'info' ? (
                <ShieldCheck className="w-4 h-4" />
              ) : (
                <Check className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-xs font-semibold text-white">{toast.title}</div>
              {toast.description && (
                <p className="text-[11px] text-slate-300 leading-relaxed">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="text-slate-400 hover:text-white p-0.5 shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
