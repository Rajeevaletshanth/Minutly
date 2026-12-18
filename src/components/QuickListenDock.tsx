import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Bell,
  BellOff,
  BookOpen,
  ExternalLink,
  Headphones,
  Loader2,
  MessageSquare,
  Mic,
  PictureInPicture2,
  Square,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';

import { getDirectBackendUrl, parseJsonSafe } from '../lib/api';

// import type { SttEngineId } from '../types/session';

interface QuickAnswerItem {
  id: string;
  questionText: string;
  answerMarkdown: string;
  explanationMarkdown?: string;
  isExplaining?: boolean;
  explainError?: string;
  createdAt: string;
}

interface QuickListenDockProps {
  displayCaptureBlocked: boolean;
  // Disabled STT selector / HF Space props:
  // sttEngine: SttEngineId;
  // hfSpaceUrl: string;
  // onChangeSttEngine: (engine: SttEngineId) => void;
  onShowToast: (toast: {
    title: string;
    description?: string;
    variant?: 'success' | 'info';
  }) => void;
}

type AudioSourceMode = 'system' | 'mic';

function renderInlineBold(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#0F172A]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderFormattedMarkdown(text: string): React.ReactNode {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  return (
    <div className="space-y-1.5">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span aria-hidden="true" className="text-[#64748B] select-none shrink-0">
                –
              </span>
              <span className="leading-relaxed">{renderInlineBold(trimmed.slice(2))}</span>
            </div>
          );
        }
        return (
          <p key={i} className="leading-relaxed">
            {renderInlineBold(trimmed)}
          </p>
        );
      })}
    </div>
  );
}

function stripMarkdownToPlainText(md: string): string {
  return md.replace(/\*\*/g, '').replace(/^\s*[-*]\s+/gm, '• ').trim();
}

export const QuickListenDock: React.FC<QuickListenDockProps> = ({
  displayCaptureBlocked,
  onShowToast,
}) => {
  const shouldReduceMotion = useReducedMotion();

  const [audioSource, setAudioSource] = useState<AudioSourceMode>(() =>
    displayCaptureBlocked ? 'mic' : 'system'
  );
  const [panelOpen, setPanelOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isAnswering, setIsAnswering] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [streamArmed, setStreamArmed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [items, setItems] = useState<QuickAnswerItem[]>([]);
  const [tabAlertsEnabled, setTabAlertsEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission === 'granted';
    }
    return false;
  });

  // Document Picture-in-Picture support for always-on-top cross-tab floating view
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const pipSupported =
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { documentPictureInPicture?: unknown }).documentPictureInPicture);

  const armedStreamRef = useRef<MediaStream | null>(null);
  const armedSourceRef = useRef<AudioSourceMode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const isListeningRef = useRef(false);
  const isAnsweringRef = useRef(false);

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  useEffect(() => {
    isAnsweringRef.current = isAnswering;
  }, [isAnswering]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [items.length, isAnswering]);

  const stopMeterAndTimer = useCallback(() => {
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
    setAudioLevel(0);
  }, []);

  const releaseArmedStream = useCallback(() => {
    stopMeterAndTimer();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    if (armedStreamRef.current) {
      armedStreamRef.current.getTracks().forEach((t) => t.stop());
      armedStreamRef.current = null;
    }
    armedSourceRef.current = null;
    setStreamArmed(false);
    setIsListening(false);
  }, [stopMeterAndTimer]);

  useEffect(() => {
    return () => {
      releaseArmedStream();
      if (pipWindow && !pipWindow.closed) {
        pipWindow.close();
      }
    };
  }, [pipWindow, releaseArmedStream]);

  const sendCrossTabNotification = useCallback(
    (questionText: string, answerMarkdown: string) => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;
      if (!tabAlertsEnabled && !document.hidden) return;

      try {
        const plainAnswer = stripMarkdownToPlainText(answerMarkdown);
        const body = questionText
          ? `${plainAnswer}\n\nHeard: "${questionText.slice(0, 90)}${questionText.length > 90 ? '...' : ''}"`
          : plainAnswer;

        const notification = new Notification('Minutly Answer', {
          body,
          icon: '/assets/aistudio/Gemini_Generated_Image_arme5marme5marme_61f35093.jpeg',
          requireInteraction: true,
          tag: 'minutly-quick-answer',
        });

        notification.onclick = () => {
          window.focus();
          setPanelOpen(true);
          notification.close();
        };
      } catch {
        // Notification blocked or unsupported in frame
      }
    },
    [tabAlertsEnabled]
  );

  const handleEnableTabAlerts = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      onShowToast({
        title: 'Notifications unsupported',
        description: 'This browser does not support desktop tab notifications.',
        variant: 'info',
      });
      return;
    }

    if (tabAlertsEnabled) {
      setTabAlertsEnabled(false);
      return;
    }

    if (Notification.permission === 'granted') {
      setTabAlertsEnabled(true);
      onShowToast({
        title: 'Tab notifications active',
        description: 'Answers will appear in a persistent notification across tabs until closed.',
        variant: 'success',
      });
      return;
    }

    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setTabAlertsEnabled(true);
        onShowToast({
          title: 'Tab notifications enabled',
          description: 'Answers will show in persistent notifications even when viewing other tabs.',
          variant: 'success',
        });
      } else {
        onShowToast({
          title: 'Notification permission denied',
          description: 'Allow notifications in browser site settings, or use Float Over Tabs.',
          variant: 'info',
        });
      }
    } catch {
      onShowToast({
        title: 'Could not request notifications',
        description: 'Open Minutly in a standalone tab or use Float Over Tabs.',
        variant: 'info',
      });
    }
  };

  const processCapturedAudio = useCallback(
    async (blob: Blob, mimeType: string) => {
      if (blob.size < 1200) {
        setErrorMsg('Clip was too short. Press Listen, capture the question, then press Stop.');
        return;
      }

      setIsAnswering(true);
      setErrorMsg(null);
      setPanelOpen(true);

      try {
        const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
        const formData = new FormData();
        formData.append('audio', blob, `quick-listen.${ext}`);
        formData.append('sttEngine', 'groq-whisper');
        // formData.append('hfSpaceUrl', hfSpaceUrl);

        const directBase = getDirectBackendUrl();
        const res = await fetch(`${directBase}/api/quick-listen/answer`, {
          method: 'POST',
          credentials: 'include',
          body: formData,
        });
        const data = await parseJsonSafe<{
          questionText: string;
          answerMarkdown: string;
          error?: string;
        }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Could not process that audio clip.');
        }

        const newItem: QuickAnswerItem = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          questionText: data.questionText,
          answerMarkdown: data.answerMarkdown,
          createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        };

        setItems((prev) => [...prev, newItem]);
        sendCrossTabNotification(data.questionText, data.answerMarkdown);
      } catch (err) {
        setErrorMsg((err as Error).message || 'Failed to answer audio.');
      } finally {
        setIsAnswering(false);
      }
    },
    [sendCrossTabNotification]
  );

  const startListening = useCallback(async () => {
    if (isListeningRef.current || isAnsweringRef.current) return;
    setErrorMsg(null);
    setPanelOpen(true);

    try {
      let stream = armedStreamRef.current;

      const hasLiveTrack =
        stream && stream.getAudioTracks().some((track) => track.readyState === 'live');

      if (!hasLiveTrack || armedSourceRef.current !== audioSource) {
        if (stream) {
          stream.getTracks().forEach((t) => t.stop());
          armedStreamRef.current = null;
        }

        let rawStream: MediaStream;
        let resolvedSource: AudioSourceMode = audioSource;
        if (audioSource === 'system') {
          if (!navigator.mediaDevices?.getDisplayMedia) {
            resolvedSource = 'mic';
            setAudioSource('mic');
            rawStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            try {
              rawStream = await navigator.mediaDevices.getDisplayMedia({
                video: { displaySurface: 'monitor' },
                audio: {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                  suppressLocalAudioPlayback: false,
                },
                systemAudio: 'include',
                monitorTypeSurfaces: 'include',
                selfBrowserSurface: 'exclude',
              } as DisplayMediaStreamOptions);
              rawStream.getVideoTracks().forEach((t) => t.stop());
              if (rawStream.getAudioTracks().length === 0) {
                rawStream.getTracks().forEach((t) => t.stop());
                throw new Error(
                  'No audio track shared. Select "Entire Screen" with "Share system audio" enabled to capture all browser & PC audio.'
                );
              }
            } catch (displayErr) {
              const displayMsg = (displayErr as Error).message || '';
              if (
                displayMsg.includes('display-capture') ||
                displayMsg.includes('permissions policy')
              ) {
                resolvedSource = 'mic';
                setAudioSource('mic');
                rawStream = await navigator.mediaDevices.getUserMedia({ audio: true });
              } else {
                throw displayErr;
              }
            }
          }
        } else {
          rawStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }

        stream = new MediaStream(rawStream.getAudioTracks());
        armedStreamRef.current = stream;
        armedSourceRef.current = resolvedSource;
        setStreamArmed(true);

        stream.getAudioTracks()[0].onended = () => {
          armedStreamRef.current = null;
          armedSourceRef.current = null;
          setStreamArmed(false);
          if (isListeningRef.current) {
            stopMeterAndTimer();
            setIsListening(false);
          }
        };
      }

      if (!stream) return;

      // Live level meter
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const srcNode = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      srcNode.connect(analyser);
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const tickLevel = () => {
        analyser.getByteFrequencyData(bins);
        const avg = bins.reduce((s, v) => s + v, 0) / bins.length;
        setAudioLevel(Math.min(1, avg / 95));
        animFrameRef.current = requestAnimationFrame(tickLevel);
      };
      tickLevel();

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) {
          chunksRef.current.push(evt.data);
        }
      };

      recorder.onstop = () => {
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const audioBlob = new Blob(chunksRef.current, { type: finalMime });
        chunksRef.current = [];
        void processCapturedAudio(audioBlob, finalMime);
      };

      recorderRef.current = recorder;
      recorder.start(250);
      setElapsedSec(0);
      timerRef.current = window.setInterval(() => {
        setElapsedSec((s) => s + 1);
      }, 1000);
      setIsListening(true);
    } catch (err) {
      const msg = (err as Error).message || 'Could not start listening.';
      if (msg.includes('display-capture') || msg.includes('permissions policy')) {
        setAudioSource('mic');
        setErrorMsg(
          'PC/tab audio capture is restricted inside this embedded preview iframe. Switched to Mic—or open Minutly in a standalone tab for system audio.'
        );
      } else {
        setErrorMsg(msg);
      }
      stopMeterAndTimer();
      setIsListening(false);
    }
  }, [audioSource, processCapturedAudio, stopMeterAndTimer]);

  const stopListeningAndAnswer = useCallback(() => {
    if (!isListeningRef.current) return;
    stopMeterAndTimer();
    setIsListening(false);
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    recorderRef.current = null;
  }, [stopMeterAndTimer]);

  const toggleListen = useCallback(() => {
    if (isAnsweringRef.current) return;
    if (isListeningRef.current) {
      stopListeningAndAnswer();
    } else {
      void startListening();
    }
  }, [startListening, stopListeningAndAnswer]);

  const handleExplainMore = useCallback(async (itemId: string) => {
    const target = items.find((it) => it.id === itemId);
    if (!target || target.isExplaining || target.explanationMarkdown) return;

    setItems((prev) =>
      prev.map((it) =>
        it.id === itemId ? { ...it, isExplaining: true, explainError: undefined } : it
      )
    );

    try {
      const res = await fetch('/api/quick-listen/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          questionText: target.questionText,
          answerMarkdown: target.answerMarkdown,
        }),
      });
      const data = await parseJsonSafe<{ explanationMarkdown?: string; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not expand explanation.');
      }
      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? {
                ...it,
                isExplaining: false,
                explanationMarkdown: data.explanationMarkdown,
              }
            : it
        )
      );
    } catch (err) {
      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? {
                ...it,
                isExplaining: false,
                explainError: (err as Error).message || 'Explanation failed.',
              }
            : it
        )
      );
    }
  }, [items]);

  // Global "\" (backslash) hotkey inside Minutly window AND inside Picture-in-Picture window
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== '\\' && e.code !== 'Backslash') return;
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
      e.preventDefault();
      toggleListen();
    };

    window.addEventListener('keydown', handleKeyDown);
    if (pipWindow && !pipWindow.closed) {
      pipWindow.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (pipWindow && !pipWindow.closed) {
        pipWindow.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [pipWindow, toggleListen]);

  // Toggle always-on-top Document Picture-in-Picture window for multi-tab floating
  const handleTogglePip = async () => {
    if (pipWindow && !pipWindow.closed) {
      pipWindow.close();
      setPipWindow(null);
      return;
    }

    const dpip = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (!dpip) return;

    try {
      const win = await dpip.requestWindow({ width: 390, height: 380 });
      // Copy document stylesheets so Tailwind styling applies identically inside the floating PiP window
      Array.from(document.styleSheets).forEach((sheet) => {
        try {
          if (sheet.href) {
            const link = win.document.createElement('link');
            link.rel = 'stylesheet';
            link.href = sheet.href;
            win.document.head.appendChild(link);
          } else if (sheet.cssRules) {
            const style = win.document.createElement('style');
            style.textContent = Array.from(sheet.cssRules)
              .map((r) => r.cssText)
              .join('\n');
            win.document.head.appendChild(style);
          }
        } catch {
          // ignore cross-origin stylesheet restrictions
        }
      });

      win.document.title = 'Minutly · Quick Listen';
      win.document.body.className = 'bg-[#F8FAFC] text-[#0F172A] m-0 p-3';
      win.addEventListener('pagehide', () => setPipWindow(null));
      setPipWindow(win);
      setPanelOpen(true);
    } catch {
      onShowToast({
        title: 'Pop-out blocked in embedded frame',
        description: 'Open Minutly in a standalone tab to float over other tabs, or enable Tab Alerts.',
        variant: 'info',
      });
    }
  };

  const renderCardBody = (isPipMode: boolean) => (
    <div
      className={`flex flex-col bg-white border border-[#E2E8F0] text-[#0F172A] ${
        isPipMode
          ? 'rounded-2xl h-[calc(100vh-1.5rem)]'
          : 'rounded-[24px] shadow-[0_24px_60px_-15px_rgba(15,23,42,0.22)] max-h-[72vh]'
      } overflow-hidden`}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="text-xs font-bold text-[#0F172A] whitespace-nowrap">
            Quick Listen
          </div>
          <div className="inline-flex items-center gap-0.5 p-0.5 bg-white border border-[#E2E8F0] rounded-full">
            <button
              type="button"
              disabled={isListening}
              onClick={() => setAudioSource('system')}
              className={`px-2 py-0.5 text-[10px] font-medium rounded-full transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                audioSource === 'system'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
              title="Listen to all browser & PC system audio"
            >
              All Audio
            </button>
            <button
              type="button"
              disabled={isListening}
              onClick={() => setAudioSource('mic')}
              className={`px-2 py-0.5 text-[10px] font-medium rounded-full transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                audioSource === 'mic'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
              title="Listen via microphone"
            >
              Mic
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {streamArmed && !isListening && (
            <button
              type="button"
              onClick={releaseArmedStream}
              title="Disconnect shared audio stream"
              aria-label="Disconnect shared audio stream"
              className="p-1.5 rounded-full text-[#64748B] hover:text-[#DC2626] hover:bg-white transition-colors cursor-pointer"
            >
              <Unplug className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={handleEnableTabAlerts}
            title={
              tabAlertsEnabled
                ? 'Cross-tab notifications active (click to mute)'
                : 'Enable persistent notification when answering in another tab'
            }
            aria-label="Toggle cross-tab notifications"
            className={`p-1.5 rounded-full transition-colors cursor-pointer ${
              tabAlertsEnabled
                ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                : 'text-[#64748B] hover:text-[#0F172A] hover:bg-white'
            }`}
          >
            {tabAlertsEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
          </button>

          {!isPipMode && pipSupported && (
            <button
              type="button"
              onClick={handleTogglePip}
              title="Float mini window over other tabs"
              aria-label="Float over tabs"
              className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                pipWindow && !pipWindow.closed
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#64748B] hover:text-[#0F172A] hover:bg-white'
              }`}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (isPipMode && pipWindow) {
                pipWindow.close();
                setPipWindow(null);
              } else {
                setPanelOpen(false);
              }
            }}
            aria-label="Close quick listen panel"
            className="p-1.5 rounded-full text-[#64748B] hover:text-[#0F172A] hover:bg-white transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Live Listening / Processing Strip */}
      {(isListening || isAnswering) && (
        <div className="px-4 py-2.5 bg-[#0F172A] text-white flex items-center justify-between gap-3 shrink-0">
          {isListening ? (
            <>
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <span className="w-2 h-2 rounded-full bg-[#3B82F6] animate-pulse shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium flex items-center justify-between gap-2">
                    <span>
                      Listening ({audioSource === 'system' ? 'All Audio' : 'Mic'})
                    </span>
                    <span className="font-mono tabular-nums text-slate-300">
                      0:{elapsedSec.toString().padStart(2, '0')}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1 w-full bg-white/15 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-white rounded-full transition-[width] duration-75"
                      style={{ width: `${Math.max(8, Math.round(audioLevel * 100))}%` }}
                    />
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={stopListeningAndAnswer}
                className="px-3 py-1.5 rounded-full bg-white text-[#0F172A] hover:bg-slate-100 text-[11px] font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-[#0F172A]" />
                Stop
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2 text-[11px] font-medium py-0.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Processing question and drafting fast reply...</span>
            </div>
          )}
        </div>
      )}

      {/* Chat Thread */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5 bg-white">
        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B] leading-relaxed">
            {errorMsg}
          </div>
        )}

        {items.length === 0 && !isListening && !isAnswering && !errorMsg && (
          <div className="py-5 text-center space-y-2">
            <p className="text-xs font-medium text-[#0F172A]">
              Listen to any call, video, or spoken question
            </p>
            <p className="text-[11px] text-[#64748B] leading-relaxed max-w-[280px] mx-auto">
              Press <span className="font-semibold text-[#0F172A]">Listen</span> (or press{' '}
              <kbd className="px-1.5 py-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded text-[10px] font-mono">
                \
              </kbd>
              ) while audio plays, then press again when the question ends for an instant 1–3 line
              answer.
            </p>
            {displayCaptureBlocked && audioSource === 'mic' && (
              <button
                type="button"
                onClick={() => window.open(window.location.href, '_blank', 'noopener')}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline pt-1 cursor-pointer"
              >
                Open in standalone tab for system/browser audio
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {items.map((item) => (
          <div key={item.id} className="space-y-2">
            {/* Heard Question Bubble */}
            <div className="flex justify-end">
              <div className="max-w-[88%] bg-[#F1F5F9] text-[#475569] rounded-2xl rounded-br-sm px-3.5 py-2 text-xs leading-relaxed">
                <span className="font-medium text-[#0F172A]">Heard: </span>
                {item.questionText}
              </div>
            </div>

            {/* Crisp 1-3 Line Chat Answer Bubble */}
            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl rounded-bl-sm p-3.5 space-y-2.5">
              <div className="text-[13px] text-[#334155]">
                {renderFormattedMarkdown(item.answerMarkdown)}
              </div>

              {item.explanationMarkdown && (
                <div className="pt-2.5 border-t border-[#E2E8F0] text-xs text-[#475569]">
                  <div className="text-[11px] font-semibold text-[#0F172A] mb-1">
                    Detailed Explanation
                  </div>
                  {renderFormattedMarkdown(item.explanationMarkdown)}
                </div>
              )}

              {item.explainError && (
                <p className="text-[11px] text-[#DC2626]">{item.explainError}</p>
              )}

              {!item.explanationMarkdown && (
                <div className="flex items-center justify-between pt-0.5">
                  <button
                    type="button"
                    disabled={item.isExplaining}
                    onClick={() => handleExplainMore(item.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[#E2E8F0] text-[11px] font-semibold text-[#0F172A] hover:border-[#0F172A] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                  >
                    {item.isExplaining ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Explaining...
                      </>
                    ) : (
                      <>
                        <BookOpen className="w-3 h-3 text-[#1D4ED8]" />
                        Explain More
                      </>
                    )}
                  </button>
                  <span className="text-[10px] text-[#94A3B8] tabular-nums">{item.createdAt}</span>
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={chatBottomRef} />
      </div>

      {/* Footer Control Bar */}
      <div className="px-4 py-2.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          disabled={isAnswering}
          onClick={toggleListen}
          className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
            isListening
              ? 'bg-[#DC2626] text-white hover:bg-[#B91C1C]'
              : 'bg-[#0F172A] text-white hover:bg-[#1E293B]'
          }`}
        >
          {isAnswering ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Answering...
            </>
          ) : isListening ? (
            <>
              <Square className="w-3 h-3 fill-white" />
              Stop &amp; Answer
            </>
          ) : (
            <>
              {audioSource === 'system' ? (
                <Headphones className="w-3.5 h-3.5" />
              ) : (
                <Mic className="w-3.5 h-3.5" />
              )}
              {items.length > 0 ? 'Ask Next' : 'Listen'}
            </>
          )}
        </button>

        <div className="flex items-center gap-2 text-[11px] text-[#64748B]">
          {/*
          // Disabled: Quick Listen STT dropdown (locked to Groq Whisper Large v3 Turbo)
          <select
            aria-label="Quick Listen STT engine"
            disabled={isListening || isAnswering}
            value={sttEngine}
            onChange={(e) => onChangeSttEngine(e.target.value as SttEngineId)}
            className="text-[10px] font-medium bg-white border border-[#E2E8F0] rounded-full px-2 py-1 text-[#0F172A] max-w-[165px] truncate focus:outline-none disabled:opacity-60 cursor-pointer"
            title="Select speech-to-text model"
          >
            <option value="groq-whisper">Groq Whisper</option>
            <option value="hf-faster-whisper-turbo">HF ZeroGPU · turbo</option>
            <option value="hf-faster-whisper-small">HF ZeroGPU · small</option>
            <option value="hf-faster-whisper-base">HF ZeroGPU · base</option>
          </select>
          */}
          <span>Groq Whisper · \ hotkey</span>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setItems([])}
              className="inline-flex items-center gap-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              title="Clear quick answers"
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3 no-print">
        {/* Expandable Quick-Listen Chat & Answer Card (stays open until manually closed) */}
        <AnimatePresence>
          {panelOpen && (
            <motion.div
              initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.97 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="w-[min(390px,calc(100vw-2.5rem))]"
            >
              {renderCardBody(false)}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating Hover Pill / Action Button */}
        <div
          onMouseEnter={() => setIsHovered(true)}
          onMouseLeave={() => setIsHovered(false)}
          className="relative flex items-center gap-1.5"
        >
          {/* Hover Tooltip when collapsed */}
          <AnimatePresence>
            {isHovered && !panelOpen && !isListening && (
              <motion.div
                initial={{ opacity: 0, x: 6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={{ duration: 0.14 }}
                className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-white border border-[#E2E8F0] rounded-full shadow-md text-[11px] text-[#475569] whitespace-nowrap"
              >
                <span>
                  Press to listen ({audioSource === 'system' ? 'All Audio' : 'Mic'})
                </span>
                <kbd className="px-1.5 py-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded text-[10px] font-mono text-[#0F172A]">
                  \
                </kbd>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex items-center bg-[#0F172A] text-white rounded-full shadow-[0_18px_40px_-10px_rgba(15,23,42,0.45)] border border-white/10 p-1 gap-1">
            <button
              type="button"
              disabled={isAnswering}
              onClick={toggleListen}
              className={`px-4 py-2 rounded-full text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer disabled:opacity-70 ${
                isListening
                  ? 'bg-[#DC2626] text-white hover:bg-[#B91C1C]'
                  : 'bg-[#0F172A] text-white hover:bg-[#1E293B]'
              }`}
            >
              {isAnswering ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Answering...</span>
                </>
              ) : isListening ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse shrink-0" />
                  <span>Stop &amp; Answer</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-90">
                    0:{elapsedSec.toString().padStart(2, '0')}
                  </span>
                </>
              ) : (
                <>
                  {audioSource === 'system' ? (
                    <Headphones className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{streamArmed ? 'Listen' : 'Listen & Answer'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setPanelOpen((prev) => !prev)}
              aria-label={panelOpen ? 'Minimize quick answer panel' : 'Open quick answer panel'}
              className="relative w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              {items.length > 0 && !panelOpen && (
                <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#3B82F6] ring-2 ring-[#0F172A]" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Optional Always-On-Top Document Picture-in-Picture Portal for Multi-Tab Floating */}
      {pipWindow &&
        !pipWindow.closed &&
        createPortal(renderCardBody(true), pipWindow.document.body)}
    </>
  );
};
