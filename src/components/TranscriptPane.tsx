import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowDownUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Loader2,
  Pencil,
  PictureInPicture2,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import type { SessionDTO, TranscriptSegmentDTO } from '../types/session';
import { formatSeconds, resolveSpeakerName } from '../utils/exportSession';
import { parseJsonSafe } from '../lib/api';

interface TranscriptPaneProps {
  session: SessionDTO;
  segments: TranscriptSegmentDTO[];
  highlightedTimeSec: number | null;
  isCapturing?: boolean;
  isLiveTranscribing?: boolean;
  audioLevel?: number;
  captureElapsedSec?: number;
  onShowToast?: (toast: {
    title: string;
    description?: string;
    variant?: 'success' | 'info';
  }) => void;
  onRenameSpeaker: (speakerId: string, displayName: string) => Promise<void>;
  onClearSpeakerMap: () => Promise<void>;
  onUpdateSegment: (
    segmentId: string,
    patch: Partial<TranscriptSegmentDTO>
  ) => Promise<void>;
  onDeleteSegment: (segmentId: string) => Promise<void>;
  onClearSegments: () => Promise<void>;
  onAddSegment: (speakerId: string, text: string, startSec?: number) => Promise<void>;
}

interface QuestionAnswerState {
  loading: boolean;
  answerMarkdown?: string;
  engine?: string;
  error?: string;
  explanationMarkdown?: string;
  explaining?: boolean;
  explainError?: string;
}

const SPEAKER_TEXT_COLORS = [
  'text-[#1D4ED8]',
  'text-[#0F766E]',
  'text-[#B45309]',
  'text-[#6D28D9]',
  'text-[#BE123C]',
];

const SPEAKER_DOT_COLORS = [
  'bg-[#1D4ED8]',
  'bg-[#0F766E]',
  'bg-[#B45309]',
  'bg-[#6D28D9]',
  'bg-[#BE123C]',
];

function getSpeakerPaletteIndex(speakerId: string): number {
  let hash = 0;
  for (let i = 0; i < speakerId.length; i++) {
    hash = (hash * 31 + speakerId.charCodeAt(i)) % SPEAKER_TEXT_COLORS.length;
  }
  return Math.abs(hash) % SPEAKER_TEXT_COLORS.length;
}

function getSpeakerColorClass(speakerId: string): string {
  return SPEAKER_TEXT_COLORS[getSpeakerPaletteIndex(speakerId)];
}

function getSpeakerDotClass(speakerId: string): string {
  return SPEAKER_DOT_COLORS[getSpeakerPaletteIndex(speakerId)];
}

function parseTimestampInput(raw: string, fallbackSec: number): number {
  const cleaned = raw.trim();
  if (!cleaned) return fallbackSec;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    return Math.max(0, Math.round(Number(cleaned)));
  }
  const parts = cleaned.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) {
    return fallbackSec;
  }
  if (parts.length === 2) {
    return Math.max(0, Math.round(parts[0] * 60 + parts[1]));
  }
  if (parts.length === 3) {
    return Math.max(0, Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]));
  }
  return fallbackSec;
}

function isTranscriptQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes('?')) return true;

  // Catch spoken questions even when STT drops the trailing question mark
  const sentences = trimmed.split(/(?<=[.!])\s+|\n+/);
  for (const rawSentence of sentences) {
    const s = rawSentence.trim().toLowerCase().replace(/^["'“‘(]+/, '');
    if (!s || s.split(/\s+/).length < 3) continue;

    if (
      /^(can you|could you|would you|will you|should we|should i|do you|does anyone|does this|does it|did you|did we|is there|are there|is it|are we|are you|have you|has anyone|can someone|could someone|would someone|can anyone|could anyone|may i|shall we|any questions|anyone know)\b/.test(
        s
      )
    ) {
      return true;
    }

    if (
      /^(what|why|how|when|where|who|whom|whose|which)\s+(is|are|was|were|do|does|did|can|could|would|will|should|have|has|had|'s|'re)\b/.test(
        s
      )
    ) {
      return true;
    }

    if (/^(what's|how's|why's|where's|who's)\b/.test(s)) {
      return true;
    }
  }

  return false;
}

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

function renderAnswerMarkdown(text: string, compact = false): React.ReactNode {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  return (
    <div className={`space-y-1 ${compact ? 'text-xs' : 'text-[13px]'} text-[#1E293B]`}>
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={i} className="flex items-start gap-2 pl-0.5">
              <span aria-hidden="true" className="text-[#DC2626] select-none shrink-0">
                •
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

export const TranscriptPane: React.FC<TranscriptPaneProps> = ({
  session,
  segments,
  highlightedTimeSec,
  isCapturing = false,
  isLiveTranscribing = false,
  audioLevel = 0,
  captureElapsedSec = 0,
  onShowToast,
  onRenameSpeaker,
  onClearSpeakerMap,
  onUpdateSegment,
  onDeleteSegment,
  onClearSegments,
  onAddSegment,
}) => {
  const shouldReduceMotion = useReducedMotion();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  // Opt-in question tracking (disabled by default)
  const [trackQuestions, setTrackQuestions] = useState(false);
  const [blinkQuestions, setBlinkQuestions] = useState(true);
  const [activeFilterTab, setActiveFilterTab] = useState<'all' | 'questions'>('all');
  const [expandedQuestionIds, setExpandedQuestionIds] = useState<Record<string, boolean>>({});
  const [questionAnswers, setQuestionAnswers] = useState<Record<string, QuestionAnswerState>>({});

  const [activeSpeakerPopover, setActiveSpeakerPopover] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [segmentTextDraft, setSegmentTextDraft] = useState('');
  const [segmentTimeDraft, setSegmentTimeDraft] = useState('');
  const [addingLine, setAddingLine] = useState(false);
  const [newLineSpeaker, setNewLineSpeaker] = useState('SPEAKER_00');
  const [newLineTime, setNewLineTime] = useState('00:00');
  const [newLineText, setNewLineText] = useState('');
  const [confirmClearTranscript, setConfirmClearTranscript] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  // Floating Mini Window state (Document Picture-in-Picture + in-app overlay fallback)
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [inAppMiniOpen, setInAppMiniOpen] = useState(false);
  const [miniLargeText, setMiniLargeText] = useState(false);

  const segmentRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const miniScrollRef = useRef<HTMLDivElement | null>(null);
  const questionAnswersRef = useRef<Record<string, QuestionAnswerState>>({});

  useEffect(() => {
    questionAnswersRef.current = questionAnswers;
  }, [questionAnswers]);

  // Reset per-session expanded cards when switching sessions
  useEffect(() => {
    setExpandedQuestionIds({});
    setQuestionAnswers({});
  }, [session.id]);

  const uniqueSpeakerIds = useMemo(() => {
    const ids = new Set<string>(Object.keys(session.speakerMap));
    segments.forEach((s) => ids.add(s.speakerId));
    return Array.from(ids);
  }, [segments, session.speakerMap]);

  const mappedSpeakerCount = Object.keys(session.speakerMap || {}).length;

  const questionSegmentIds = useMemo(() => {
    const set = new Set<string>();
    if (!trackQuestions) return set;
    for (const seg of segments) {
      if (isTranscriptQuestion(seg.text)) {
        set.add(seg.id);
      }
    }
    return set;
  }, [segments, trackQuestions]);

  const chronologicalSegments = useMemo(() => {
    return [...segments].sort((a, b) => a.orderIndex - b.orderIndex || a.start - b.start);
  }, [segments]);

  const orderedSegments = useMemo(() => {
    return sortOrder === 'newest' ? [...chronologicalSegments].reverse() : chronologicalSegments;
  }, [chronologicalSegments, sortOrder]);

  const latestFirstSegments = useMemo(() => {
    return [...chronologicalSegments].reverse();
  }, [chronologicalSegments]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedSegments.filter((seg) => {
      if (activeFilterTab === 'questions') {
        if (!trackQuestions || !questionSegmentIds.has(seg.id)) return false;
      }
      if (!q) return true;
      const spk = resolveSpeakerName(seg.speakerId, session.speakerMap).toLowerCase();
      return seg.text.toLowerCase().includes(q) || spk.includes(q);
    });
  }, [
    orderedSegments,
    activeFilterTab,
    trackQuestions,
    questionSegmentIds,
    searchQuery,
    session.speakerMap,
  ]);

  const miniFilteredSegments = useMemo(() => {
    if (activeFilterTab !== 'questions') return latestFirstSegments;
    if (!trackQuestions) return [];
    return latestFirstSegments.filter((seg) => questionSegmentIds.has(seg.id));
  }, [latestFirstSegments, activeFilterTab, trackQuestions, questionSegmentIds]);

  // Smoothly keep latest entry visible at the top when new segments arrive in Latest First mode
  useEffect(() => {
    if (sortOrder === 'newest' && scrollContainerRef.current) {
      if (scrollContainerRef.current.scrollTop < 96) {
        scrollContainerRef.current.scrollTo({
          top: 0,
          behavior: shouldReduceMotion ? 'auto' : 'smooth',
        });
      }
    }
  }, [segments.length, sortOrder, shouldReduceMotion]);

  useEffect(() => {
    if (miniScrollRef.current && miniScrollRef.current.scrollTop < 80) {
      miniScrollRef.current.scrollTo({
        top: 0,
        behavior: shouldReduceMotion ? 'auto' : 'smooth',
      });
    }
  }, [segments.length, shouldReduceMotion]);

  useEffect(() => {
    return () => {
      if (pipWindow && !pipWindow.closed) {
        pipWindow.close();
      }
    };
  }, [pipWindow]);

  useEffect(() => {
    if (highlightedTimeSec === null || segments.length === 0) return;
    let closest = segments[0];
    let minDiff = Math.abs(segments[0].start - highlightedTimeSec);
    for (const seg of segments) {
      const diff = Math.abs(seg.start - highlightedTimeSec);
      if (diff < minDiff) {
        minDiff = diff;
        closest = seg;
      }
    }
    if (closest) {
      setHighlightedId(closest.id);
      const el = segmentRefs.current[closest.id];
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const timer = setTimeout(() => setHighlightedId(null), 2600);
      return () => clearTimeout(timer);
    }
  }, [highlightedTimeSec, segments]);

  const buildSurroundingContext = useCallback(
    (targetSegId: string): string => {
      const idx = chronologicalSegments.findIndex((s) => s.id === targetSegId);
      if (idx === -1) return '';
      const startIdx = Math.max(0, idx - 6);
      const endIdx = Math.min(chronologicalSegments.length, idx + 3);
      return chronologicalSegments
        .slice(startIdx, endIdx)
        .map((s) => {
          const spk = resolveSpeakerName(s.speakerId, session.speakerMap);
          return `[${formatSeconds(s.start)}] ${spk}: ${s.text}`;
        })
        .join('\n');
    },
    [chronologicalSegments, session.speakerMap]
  );

  const fetchAnswerForQuestion = useCallback(
    async (seg: TranscriptSegmentDTO, forceRefresh = false) => {
      const existing = questionAnswersRef.current[seg.id];
      if (!forceRefresh && (existing?.loading || existing?.answerMarkdown)) {
        return;
      }

      setQuestionAnswers((prev) => ({
        ...prev,
        [seg.id]: { ...prev[seg.id], loading: true, error: undefined },
      }));

      try {
        const res = await fetch('/api/transcripts/answer-question', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            questionText: seg.text,
            contextText: buildSurroundingContext(seg.id),
            sessionTitle: session.title,
          }),
        });
        const data = await parseJsonSafe<{
          answerMarkdown?: string;
          engine?: string;
          error?: string;
        }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'Could not generate answer.');
        }
        setQuestionAnswers((prev) => ({
          ...prev,
          [seg.id]: {
            loading: false,
            answerMarkdown: data.answerMarkdown,
            engine: data.engine,
          },
        }));
      } catch (err) {
        setQuestionAnswers((prev) => ({
          ...prev,
          [seg.id]: {
            loading: false,
            error: (err as Error).message || 'Answer generation failed.',
          },
        }));
      }
    },
    [buildSurroundingContext, session.title]
  );

  const handleExplainQuestionMore = useCallback(async (seg: TranscriptSegmentDTO) => {
    const current = questionAnswersRef.current[seg.id];
    if (!current?.answerMarkdown || current.explaining) return;

    setQuestionAnswers((prev) => ({
      ...prev,
      [seg.id]: { ...prev[seg.id], explaining: true, explainError: undefined },
    }));

    try {
      const res = await fetch('/api/quick-listen/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          questionText: seg.text,
          answerMarkdown: current.answerMarkdown,
        }),
      });
      const data = await parseJsonSafe<{ explanationMarkdown?: string; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not expand explanation.');
      }
      setQuestionAnswers((prev) => ({
        ...prev,
        [seg.id]: {
          ...prev[seg.id],
          explaining: false,
          explanationMarkdown: data.explanationMarkdown,
        },
      }));
    } catch (err) {
      setQuestionAnswers((prev) => ({
        ...prev,
        [seg.id]: {
          ...prev[seg.id],
          explaining: false,
          explainError: (err as Error).message || 'Could not load deeper explanation.',
        },
      }));
    }
  }, []);

  const handleToggleQuestionCard = useCallback(
    (seg: TranscriptSegmentDTO) => {
      if (!trackQuestions || !questionSegmentIds.has(seg.id)) return;
      setExpandedQuestionIds((prev) => {
        const nextOpen = !prev[seg.id];
        if (nextOpen) {
          void fetchAnswerForQuestion(seg, false);
        }
        return { ...prev, [seg.id]: nextOpen };
      });
    },
    [trackQuestions, questionSegmentIds, fetchAnswerForQuestion]
  );

  const openSpeakerPopover = (speakerId: string) => {
    setActiveSpeakerPopover(speakerId);
    setRenameDraft(session.speakerMap[speakerId] || '');
  };

  const commitSpeakerRename = async (speakerId: string, name: string) => {
    await onRenameSpeaker(speakerId, name);
    setActiveSpeakerPopover(null);
    setRenameDraft('');
  };

  const startEditingSegment = (seg: TranscriptSegmentDTO) => {
    setEditingSegmentId(seg.id);
    setSegmentTextDraft(seg.text);
    setSegmentTimeDraft(formatSeconds(seg.start));
  };

  const commitSegmentEdit = async (seg: TranscriptSegmentDTO) => {
    const nextText = segmentTextDraft.trim();
    const nextStart = parseTimestampInput(segmentTimeDraft, seg.start);
    const duration = Math.max(1, seg.end - seg.start);
    if (nextText) {
      await onUpdateSegment(seg.id, {
        text: nextText,
        start: nextStart,
        end: nextStart + duration,
      });
    }
    setEditingSegmentId(null);
  };

  const toggleAddLineForm = () => {
    setAddingLine((prev) => {
      const next = !prev;
      if (next) {
        const lastEnd = segments.length > 0 ? Math.max(...segments.map((s) => s.end)) : 0;
        const nextStart = segments.length > 0 ? Math.round(lastEnd + 1) : 0;
        setNewLineTime(formatSeconds(nextStart));
      }
      return next;
    });
  };

  const handleCreateLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLineText.trim()) return;
    const lastEnd = segments.length > 0 ? Math.max(...segments.map((s) => s.end)) : 0;
    const defaultStart = segments.length > 0 ? Math.round(lastEnd + 1) : 0;
    const parsedStart = parseTimestampInput(newLineTime, defaultStart);
    await onAddSegment(
      newLineSpeaker.trim() || 'SPEAKER_00',
      newLineText.trim(),
      parsedStart
    );
    setNewLineText('');
    setAddingLine(false);
  };

  const handleToggleMiniWindow = async () => {
    if (pipWindow && !pipWindow.closed) {
      pipWindow.close();
      setPipWindow(null);
      return;
    }

    if (inAppMiniOpen) {
      setInAppMiniOpen(false);
      return;
    }

    const dpip = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (dpip) {
      try {
        const win = await dpip.requestWindow({ width: 430, height: 490 });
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

        win.document.title = `Minutly · ${session.title}`;
        win.document.body.className = 'bg-[#F8FAFC] text-[#0F172A] m-0 p-2.5';
        win.addEventListener('pagehide', () => setPipWindow(null));
        setPipWindow(win);
        return;
      } catch {
        // Fall back to in-app floating mini window when Document PiP is blocked in embedded iframe
      }
    }

    setInAppMiniOpen(true);
    onShowToast?.({
      title: 'Mini transcript window opened',
      description:
        'Floating inside this window. Open Minutly in a standalone tab to float directly over other video apps or browser tabs.',
      variant: 'info',
    });
  };

  const renderLiveTimelineNode = (compact = false) => {
    if (!isCapturing && !isLiveTranscribing) return null;

    const meterLevels = [0.45, 0.85, 0.65, 1.0, 0.55];
    return (
      <motion.div
        key="live-timeline-status"
        layout="position"
        initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
        className={`${compact ? 'px-3.5 py-3' : 'px-4 sm:px-5 py-4'} bg-gradient-to-b from-[#EFF6FF]/75 to-white border-b border-[#E2E8F0]`}
      >
        <div className="flex items-start gap-3 sm:gap-3.5">
          <div className="relative w-12 sm:w-14 shrink-0 flex flex-col items-end pt-0.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-mono tabular-nums font-semibold text-[#1D4ED8]">
                {formatSeconds(captureElapsedSec)}
              </span>
              <span className="relative flex h-3 w-3 items-center justify-center">
                {!shouldReduceMotion && (
                  <motion.span
                    animate={{ scale: [1, 1.8, 1], opacity: [0.55, 0, 0.55] }}
                    transition={{ repeat: Infinity, duration: 1.8, ease: 'easeInOut' }}
                    className="absolute inline-flex h-full w-full rounded-full bg-[#1D4ED8]"
                  />
                )}
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#1D4ED8]" />
              </span>
            </div>
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {isLiveTranscribing && (
                  <div className="relative w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                    <motion.div
                      animate={shouldReduceMotion ? undefined : { rotate: 360 }}
                      transition={{ repeat: Infinity, duration: 1.15, ease: 'linear' }}
                      className="w-3.5 h-3.5 rounded-full border-[1.5px] border-[#CBD5E1] border-t-[#0F172A] border-r-[#1D4ED8]"
                    />
                  </div>
                )}
                <span className="text-xs font-semibold text-[#0F172A] truncate">
                  {isLiveTranscribing
                    ? 'Transcribing live speech...'
                    : 'Listening for speech — latest text appears here'}
                </span>
              </div>

              <div className="flex items-end gap-0.5 h-3.5 shrink-0" aria-hidden="true">
                {meterLevels.map((factor, idx) => {
                  const pct = Math.max(
                    22,
                    Math.min(100, Math.round((0.18 + audioLevel * 0.92 * factor) * 100))
                  );
                  return (
                    <span
                      key={idx}
                      style={{ height: `${pct}%` }}
                      className="w-0.5 rounded-full bg-[#1D4ED8] transition-[height] duration-100"
                    />
                  );
                })}
              </div>
            </div>

            <div className="relative overflow-hidden rounded-xl bg-white/90 border border-[#E2E8F0] px-3 py-2 space-y-1.5">
              <div
                className={`h-2 rounded-full bg-[#E2E8F0] ${
                  isLiveTranscribing ? 'w-4/5' : 'w-2/3 opacity-70'
                }`}
              />
              <div
                className={`h-2 rounded-full bg-[#F1F5F9] ${
                  isLiveTranscribing ? 'w-3/5' : 'w-1/2 opacity-60'
                }`}
              />
              {!shouldReduceMotion && (
                <motion.div
                  animate={{ x: ['-100%', '220%'] }}
                  transition={{
                    repeat: Infinity,
                    duration: isLiveTranscribing ? 1.25 : 2.2,
                    ease: 'easeInOut',
                  }}
                  className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/85 to-transparent"
                />
              )}
            </div>
          </div>
        </div>
      </motion.div>
    );
  };

  const renderExpandedQuestionAnswer = (seg: TranscriptSegmentDTO, compact = false) => {
    const state = questionAnswers[seg.id];
    const isExpanded = Boolean(expandedQuestionIds[seg.id]);

    return (
      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div
            initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`mt-2.5 rounded-xl border border-[#FECACA] bg-white ${
                compact ? 'p-2.5 space-y-2' : 'p-3.5 space-y-2.5'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#B91C1C]">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>OpenAI Answer</span>
                  {state?.engine && (
                    <span className="text-[10px] font-mono font-normal text-[#64748B]">
                      · {state.engine}
                    </span>
                  )}
                </div>

                {state?.answerMarkdown && !state.loading && (
                  <button
                    type="button"
                    onClick={() => void fetchAnswerForQuestion(seg, true)}
                    className="text-[10px] font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    Regenerate
                  </button>
                )}
              </div>

              {state?.loading ? (
                <div className="flex items-center gap-2 text-xs text-[#475569] py-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#DC2626]" />
                  <span>Generating answer from transcript context...</span>
                </div>
              ) : state?.error ? (
                <div className="text-xs text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
                  <span>{state.error}</span>
                  <button
                    type="button"
                    onClick={() => void fetchAnswerForQuestion(seg, true)}
                    className="font-semibold underline shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : state?.answerMarkdown ? (
                <div className="space-y-2">
                  {renderAnswerMarkdown(state.answerMarkdown, compact)}

                  {!state.explanationMarkdown && (
                    <div className="pt-0.5 flex items-center justify-end">
                      <button
                        type="button"
                        disabled={state.explaining}
                        onClick={() => void handleExplainQuestionMore(seg)}
                        className="px-2.5 py-1 text-[11px] font-medium text-[#0F172A] bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-md inline-flex items-center gap-1 disabled:opacity-60 cursor-pointer"
                      >
                        {state.explaining ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Explaining...
                          </>
                        ) : (
                          <>
                            <BookOpen className="w-3 h-3" />
                            Explain More
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {state.explainError && (
                    <p className="text-[11px] text-[#DC2626]">{state.explainError}</p>
                  )}

                  {state.explanationMarkdown && (
                    <div className="pt-2 border-t border-[#F1F5F9] space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#475569]">
                        Deeper Explanation
                      </div>
                      {renderAnswerMarkdown(state.explanationMarkdown, compact)}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    );
  };

  const renderFilterAndTrackingBar = (compact = false) => (
    <div
      className={`${
        compact ? 'px-3.5 py-2' : 'px-4 sm:px-5 py-2.5'
      } bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs`}
    >
      {/* All / Questions Filter Tabs */}
      <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-[#E2E8F0] rounded-lg">
        <button
          type="button"
          onClick={() => setActiveFilterTab('all')}
          className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
            activeFilterTab === 'all'
              ? 'bg-[#0F172A] text-white'
              : 'text-[#475569] hover:text-[#0F172A]'
          }`}
        >
          All ({segments.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveFilterTab('questions')}
          className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
            activeFilterTab === 'questions'
              ? 'bg-[#DC2626] text-white'
              : 'text-[#475569] hover:text-[#DC2626]'
          }`}
        >
          <HelpCircle className="w-3 h-3" />
          <span>Questions</span>
          <span className="tabular-nums">
            ({trackQuestions ? questionSegmentIds.size : 0})
          </span>
        </button>
      </div>

      {/* Opt-in Track Questions Checkbox & Blink Option */}
      <div className="flex items-center gap-3">
        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#0F172A] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={trackQuestions}
            onChange={(e) => {
              const checked = e.target.checked;
              setTrackQuestions(checked);
              if (!checked && activeFilterTab === 'questions') {
                setActiveFilterTab('all');
              }
            }}
            className="w-3.5 h-3.5 rounded accent-[#DC2626] cursor-pointer"
          />
          <span>Track Questions</span>
        </label>

        {trackQuestions && (
          <label
            title="Blink red border on detected question cards"
            className="inline-flex items-center gap-1.5 text-[11px] text-[#475569] cursor-pointer select-none"
          >
            <input
              type="checkbox"
              checked={blinkQuestions}
              onChange={(e) => setBlinkQuestions(e.target.checked)}
              className="w-3.5 h-3.5 rounded accent-[#DC2626] cursor-pointer"
            />
            <span>Blink</span>
          </label>
        )}
      </div>
    </div>
  );

  const renderMiniWindowContent = (isExternalPip: boolean) => (
    <div
      className={`flex flex-col bg-white border border-[#E2E8F0] text-[#0F172A] overflow-hidden ${
        isExternalPip
          ? 'rounded-2xl h-[calc(100vh-1.25rem)]'
          : 'rounded-2xl h-full shadow-[0_24px_60px_-15px_rgba(15,23,42,0.28)]'
      }`}
    >
      {/* Mini Header */}
      <div className="px-3.5 py-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isCapturing
                ? 'bg-[#DC2626] animate-pulse'
                : isLiveTranscribing
                  ? 'bg-[#1D4ED8] animate-pulse'
                  : 'bg-[#16A34A]'
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-bold text-[#0F172A] truncate">
              Live Diarized Feed
            </div>
            <div className="text-[10px] text-[#64748B] truncate">
              {isCapturing
                ? `Listening · ${formatSeconds(captureElapsedSec)}`
                : `${segments.length} segments · Latest on top`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMiniLargeText((v) => !v)}
            title="Toggle text size"
            className="px-2 py-1 text-[10px] font-semibold bg-white border border-[#E2E8F0] rounded-full text-[#475569] hover:text-[#0F172A] cursor-pointer"
          >
            {miniLargeText ? 'A-' : 'A+'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (pipWindow && !pipWindow.closed) {
                pipWindow.close();
                setPipWindow(null);
              }
              setInAppMiniOpen(false);
            }}
            aria-label="Close floating mini transcript window"
            title="Dock back to studio"
            className="p-1 text-[#64748B] hover:text-[#0F172A] rounded-full cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Filter & Track Questions Controls inside Mini Window */}
      {renderFilterAndTrackingBar(true)}

      {/* Live Timeline Stream (Latest on top) */}
      <div ref={miniScrollRef} className="flex-1 overflow-y-auto bg-white">
        <AnimatePresence initial={false}>
          {activeFilterTab === 'all' && renderLiveTimelineNode(true)}

          {activeFilterTab === 'questions' && !trackQuestions ? (
            <div className="h-full min-h-[180px] flex flex-col items-center justify-center px-5 text-center space-y-2.5">
              <HelpCircle className="w-5 h-5 text-[#DC2626]" />
              <p className="text-xs font-semibold text-[#0F172A]">
                Question tracking is turned off
              </p>
              <p className="text-[11px] text-[#64748B]">
                Enable Track Questions to highlight questions in red and auto-answer them on click.
              </p>
              <button
                type="button"
                onClick={() => setTrackQuestions(true)}
                className="px-3 py-1.5 text-[11px] font-medium bg-[#DC2626] text-white rounded-full hover:bg-[#B91C1C] cursor-pointer"
              >
                Enable Track Questions
              </button>
            </div>
          ) : miniFilteredSegments.length === 0 ? (
            <div className="h-full min-h-[180px] flex flex-col items-center justify-center px-5 text-center space-y-1.5">
              <p className="text-xs font-medium text-[#0F172A]">
                {activeFilterTab === 'questions'
                  ? 'No questions detected yet'
                  : 'Waiting for live speech'}
              </p>
              <p className="text-[11px] text-[#64748B]">
                {activeFilterTab === 'questions'
                  ? 'Detected questions in the live feed will appear here automatically.'
                  : 'Keep this mini window over your video player—new spoken lines appear at the top.'}
              </p>
            </div>
          ) : (
            <div className="p-2.5 space-y-2">
              {miniFilteredSegments.map((seg, idx) => {
                const displayName = resolveSpeakerName(seg.speakerId, session.speakerMap);
                const isLatest = idx === 0;
                const isQuestion = trackQuestions && questionSegmentIds.has(seg.id);
                const isExpanded = Boolean(expandedQuestionIds[seg.id]);
                const shouldBlink = isQuestion && blinkQuestions && !shouldReduceMotion;

                return (
                  <motion.div
                    key={seg.id}
                    layout="position"
                    initial={
                      shouldReduceMotion
                        ? { opacity: 1 }
                        : { opacity: 0, y: -12, scale: 0.985 }
                    }
                    animate={
                      shouldBlink
                        ? {
                            opacity: 1,
                            y: 0,
                            scale: 1,
                            borderColor: ['#EF4444', '#FCA5A5', '#EF4444'],
                            boxShadow: [
                              '0 0 0 2px rgba(239,68,68,0.18)',
                              '0 0 0 0px rgba(239,68,68,0)',
                              '0 0 0 2px rgba(239,68,68,0.18)',
                            ],
                          }
                        : { opacity: 1, y: 0, scale: 1 }
                    }
                    transition={
                      shouldBlink
                        ? {
                            layout: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
                            borderColor: { repeat: Infinity, duration: 1.4, ease: 'easeInOut' },
                            boxShadow: { repeat: Infinity, duration: 1.4, ease: 'easeInOut' },
                            opacity: { duration: 0.24 },
                            y: { duration: 0.24 },
                          }
                        : {
                            layout: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
                            duration: 0.24,
                            ease: [0.22, 1, 0.36, 1],
                          }
                    }
                    onClick={() => isQuestion && handleToggleQuestionCard(seg)}
                    className={`rounded-xl px-3 py-2.5 transition-colors ${
                      isQuestion
                        ? 'border-2 border-[#EF4444] bg-[#FEF2F2]/65 cursor-pointer hover:bg-[#FEF2F2]'
                        : isLatest
                          ? 'border border-[#E2E8F0] bg-[#EFF6FF]/45'
                          : 'border border-[#F1F5F9] bg-white'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <div className="flex items-center gap-1.5 pt-0.5 shrink-0">
                        <span className="text-[10px] font-mono tabular-nums text-[#64748B]">
                          {formatSeconds(seg.start)}
                        </span>
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isQuestion ? 'bg-[#DC2626]' : getSpeakerDotClass(seg.speakerId)
                          }`}
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-[11px] font-semibold truncate ${getSpeakerColorClass(
                                seg.speakerId
                              )}`}
                            >
                              {displayName}
                            </span>
                            {isQuestion && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[#DC2626] bg-[#FEE2E2] border border-[#FECACA] rounded shrink-0">
                                <HelpCircle className="w-2.5 h-2.5" />
                                Question
                              </span>
                            )}
                            {isLatest && !isQuestion && (
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-[#1D4ED8] shrink-0">
                                Latest
                              </span>
                            )}
                          </div>

                          {isQuestion && (
                            <span className="text-[10px] font-medium text-[#DC2626] inline-flex items-center gap-0.5 shrink-0">
                              {isExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </span>
                          )}
                        </div>
                        <p
                          className={`leading-relaxed text-[#0F172A] ${
                            miniLargeText ? 'text-sm' : 'text-xs'
                          }`}
                        >
                          {seg.text}
                        </p>

                        {isQuestion && !isExpanded && (
                          <p className="text-[10px] font-medium text-[#B91C1C] pt-0.5">
                            Click to expand & answer with OpenAI
                          </p>
                        )}

                        {isQuestion && renderExpandedQuestionAnswer(seg, true)}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );

  const isMiniActive = Boolean(pipWindow && !pipWindow.closed) || inAppMiniOpen;

  return (
    <>
      <section className="bg-white border border-[#E2E8F0] rounded-[24px] flex flex-col min-h-[400px] lg:min-h-[520px] lg:max-h-[760px] shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)] overflow-hidden">
        {/* Header & Search */}
        <div className="px-4 sm:px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-[#0F172A]">Diarized Transcript</h2>
              {(isCapturing || isLiveTranscribing) && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#1D4ED8] animate-pulse" />
                  Live
                </span>
              )}
            </div>
            <div className="text-xs text-[#475569] flex flex-wrap items-center gap-2">
              <span className="tabular-nums">{segments.length} segments</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{uniqueSpeakerIds.length} speakers</span>
              {session.transcriptionEngine && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[160px]">{session.transcriptionEngine}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-0">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter transcript..."
                className="pl-8 pr-3 py-1.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-full text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 w-full sm:w-36"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))
              }
              title="Switch transcript order"
              className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowDownUp className="w-3.5 h-3.5 text-[#475569]" />
              {sortOrder === 'newest' ? 'Latest First' : 'Chronological'}
            </button>

            <button
              type="button"
              onClick={handleToggleMiniWindow}
              title="Open floating mini transcript window to view over playing videos"
              className={`px-3 py-1.5 text-xs font-medium rounded-full border transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer ${
                isMiniActive
                  ? 'bg-[#0F172A] border-[#0F172A] text-white'
                  : 'bg-white border-[#E2E8F0] text-[#0F172A] hover:bg-[#F1F5F9]'
              }`}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              {isMiniActive ? 'Mini Open' : 'Float Mini'}
            </button>

            <button
              type="button"
              onClick={toggleAddLineForm}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Line
            </button>

            {segments.length > 0 &&
              (confirmClearTranscript ? (
                <div className="inline-flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      await onClearSegments();
                      setConfirmClearTranscript(false);
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-[#DC2626] text-white rounded-full hover:bg-[#B91C1C] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearTranscript(false)}
                    className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-full cursor-pointer"
                    aria-label="Cancel clear transcript"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearTranscript(true)}
                  className="px-3 py-1.5 text-xs font-medium bg-white border border-[#FECACA] text-[#DC2626] rounded-full hover:bg-[#FEF2F2] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All
                </button>
              ))}
          </div>
        </div>

        {/* All / Questions Filter Tab & Opt-In Question Tracker */}
        {renderFilterAndTrackingBar(false)}

        {/* Quick Speaker Mapping Bar */}
        {uniqueSpeakerIds.length > 0 && (
          <div className="px-4 sm:px-5 py-2.5 bg-white border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="font-medium text-[#475569]">Speaker Map:</span>
              {uniqueSpeakerIds.map((spkId) => {
                const mappedName = session.speakerMap[spkId];
                const isPopoverOpen = activeSpeakerPopover === spkId;
                return (
                  <div key={spkId} className="relative">
                    <button
                      type="button"
                      onClick={() =>
                        isPopoverOpen ? setActiveSpeakerPopover(null) : openSpeakerPopover(spkId)
                      }
                      className="inline-flex items-center gap-1.5 hover:underline focus:outline-none cursor-pointer"
                    >
                      <span className={`font-semibold ${getSpeakerColorClass(spkId)}`}>
                        {mappedName || spkId}
                      </span>
                      {mappedName && (
                        <span className="text-[#94A3B8] font-mono text-[11px]">({spkId})</span>
                      )}
                      <Pencil className="w-3 h-3 text-[#94A3B8]" />
                    </button>

                    {isPopoverOpen && (
                      <div className="absolute left-0 top-full mt-2 z-30 w-64 bg-white border border-[#E2E8F0] rounded-xl shadow-lg p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5 truncate">
                            <UserCheck className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                            <span className="truncate">Rename {spkId}</span>
                          </div>
                          {mappedName && (
                            <button
                              type="button"
                              onClick={() => commitSpeakerRename(spkId, '')}
                              className="text-[11px] text-[#DC2626] hover:underline shrink-0 cursor-pointer"
                            >
                              Reset
                            </button>
                          )}
                        </div>

                        {session.participants.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {session.participants.map((p) => (
                              <button
                                key={p}
                                type="button"
                                onClick={() => commitSpeakerRename(spkId, p)}
                                className="px-2 py-1 text-[11px] font-medium bg-[#F1F5F9] hover:bg-[#0F172A] hover:text-white text-[#0F172A] rounded-full transition-colors cursor-pointer"
                              >
                                {p}
                              </button>
                            ))}
                          </div>
                        )}

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitSpeakerRename(spkId, renameDraft);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            placeholder="Enter real speaker name"
                            className="flex-1 min-w-0 text-xs border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                          />
                          <button
                            type="submit"
                            className="px-2.5 py-1.5 text-xs font-medium bg-[#0F172A] text-white rounded-lg hover:bg-[#1E293B] cursor-pointer"
                          >
                            Save
                          </button>
                        </form>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {mappedSpeakerCount > 0 && (
              <button
                type="button"
                onClick={onClearSpeakerMap}
                className="text-[11px] font-medium text-[#DC2626] hover:text-[#B91C1C] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Clear Map
              </button>
            )}
          </div>
        )}

        {/* Add Line Form with Editable Timeline Timestamp */}
        {addingLine && (
          <form
            onSubmit={handleCreateLine}
            className="px-4 sm:px-5 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-2"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={newLineTime}
                onChange={(e) => setNewLineTime(e.target.value)}
                placeholder="00:00"
                aria-label="Timeline timestamp (MM:SS or seconds)"
                title="Timeline timestamp (MM:SS or seconds)"
                className="sm:col-span-3 text-xs font-mono tabular-nums bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 text-[#0F172A]"
              />
              <input
                type="text"
                value={newLineSpeaker}
                onChange={(e) => setNewLineSpeaker(e.target.value)}
                placeholder="SPEAKER_00"
                aria-label="Speaker label"
                className="sm:col-span-3 text-xs font-mono bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 text-[#0F172A]"
              />
              <input
                type="text"
                value={newLineText}
                onChange={(e) => setNewLineText(e.target.value)}
                placeholder="Enter transcript line..."
                aria-label="Transcript line text"
                className="sm:col-span-6 text-xs bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 text-[#0F172A]"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingLine(false)}
                className="px-3 py-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3.5 py-1.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] cursor-pointer"
              >
                Append Line
              </button>
            </div>
          </form>
        )}

        {/* Smooth Timeline Transcript Body */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto relative">
          <AnimatePresence initial={false}>
            {sortOrder === 'newest' &&
              activeFilterTab === 'all' &&
              renderLiveTimelineNode(false)}

            {activeFilterTab === 'questions' && !trackQuestions ? (
              <div className="h-full min-h-[260px] flex flex-col items-center justify-center p-8 text-center space-y-3">
                <div className="w-10 h-10 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626]">
                  <HelpCircle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[#0F172A]">
                    Question tracking is off by default
                  </p>
                  <p className="text-xs text-[#475569] max-w-sm">
                    Check &ldquo;Track Questions&rdquo; above to detect questions in real time, highlight
                    them with a blinking red border, and click any question card to answer it.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTrackQuestions(true)}
                  className="px-4 py-2 text-xs font-medium bg-[#DC2626] text-white rounded-full hover:bg-[#B91C1C] transition-colors cursor-pointer"
                >
                  Enable Track Questions
                </button>
              </div>
            ) : filteredSegments.length === 0 && !isCapturing && !isLiveTranscribing ? (
              <div className="h-full min-h-[260px] flex flex-col items-center justify-center p-8 text-center">
                <p className="text-sm font-medium text-[#0F172A]">
                  {activeFilterTab === 'questions'
                    ? 'No questions detected in transcript yet'
                    : segments.length === 0
                      ? 'No transcript segments yet'
                      : 'No matching transcript lines'}
                </p>
                <p className="text-xs text-[#475569] mt-1 max-w-sm">
                  {activeFilterTab === 'questions'
                    ? 'Any incoming or existing segment containing a question will appear here automatically.'
                    : segments.length === 0
                      ? 'Start a live capture above, upload an audio/video recording, or paste an existing transcript to begin.'
                      : 'Clear or adjust your search filter to inspect all transcript segments.'}
                </p>
              </div>
            ) : (
              <div className={trackQuestions ? 'p-3 sm:p-4 space-y-2.5' : 'divide-y divide-[#F1F5F9]'}>
                {filteredSegments.map((seg, idx) => {
                  const displayName = resolveSpeakerName(seg.speakerId, session.speakerMap);
                  const isEditing = editingSegmentId === seg.id;
                  const isHighlighted = highlightedId === seg.id;
                  const isNewestRow = sortOrder === 'newest' && idx === 0;
                  const isLastRow = idx === filteredSegments.length - 1;
                  const isQuestion = trackQuestions && questionSegmentIds.has(seg.id);
                  const isExpanded = Boolean(expandedQuestionIds[seg.id]);
                  const shouldBlink = isQuestion && blinkQuestions && !shouldReduceMotion;

                  return (
                    <motion.div
                      key={seg.id}
                      layout="position"
                      initial={
                        shouldReduceMotion
                          ? { opacity: 1 }
                          : {
                              opacity: 0,
                              y: sortOrder === 'newest' ? -14 : 12,
                              scale: 0.985,
                            }
                      }
                      animate={
                        shouldBlink
                          ? {
                              opacity: 1,
                              y: 0,
                              scale: 1,
                              borderColor: ['#EF4444', '#FCA5A5', '#EF4444'],
                              boxShadow: [
                                '0 0 0 3px rgba(239,68,68,0.16)',
                                '0 0 0 0px rgba(239,68,68,0)',
                                '0 0 0 3px rgba(239,68,68,0.16)',
                              ],
                            }
                          : { opacity: 1, y: 0, scale: 1 }
                      }
                      exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
                      transition={
                        shouldBlink
                          ? {
                              layout: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
                              borderColor: { repeat: Infinity, duration: 1.4, ease: 'easeInOut' },
                              boxShadow: { repeat: Infinity, duration: 1.4, ease: 'easeInOut' },
                              opacity: { duration: 0.26 },
                              y: { duration: 0.26, ease: [0.22, 1, 0.36, 1] },
                            }
                          : {
                              layout: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
                              duration: 0.26,
                              ease: [0.22, 1, 0.36, 1],
                            }
                      }
                      ref={(el) => {
                        segmentRefs.current[seg.id] = el;
                      }}
                      onClick={() => {
                        if (isQuestion && !isEditing) {
                          handleToggleQuestionCard(seg);
                        }
                      }}
                      className={`transition-colors relative ${
                        isQuestion
                          ? 'px-4 py-3.5 rounded-2xl border-2 border-[#EF4444] bg-[#FEF2F2]/65 hover:bg-[#FEF2F2] cursor-pointer'
                          : trackQuestions
                            ? `px-4 py-3.5 rounded-2xl border border-[#E2E8F0] ${
                                isHighlighted
                                  ? 'bg-[#1D4ED8]/8'
                                  : isNewestRow
                                    ? 'bg-[#F8FAFC]/80 hover:bg-[#F8FAFC]'
                                    : 'bg-white hover:bg-[#F8FAFC]'
                              }`
                            : `px-4 sm:px-5 py-3.5 ${
                                isHighlighted
                                  ? 'bg-[#1D4ED8]/8'
                                  : isNewestRow
                                    ? 'bg-[#F8FAFC]/80 hover:bg-[#F8FAFC]'
                                    : 'hover:bg-[#F8FAFC]'
                              }`
                      }`}
                    >
                      <div className="flex items-start gap-3 sm:gap-3.5">
                        {/* Timeline Timestamp + Vertical Connector Node */}
                        <div className="relative w-14 sm:w-16 shrink-0 pt-0.5 flex items-center justify-end gap-2">
                          {!isLastRow && !trackQuestions && (
                            <span
                              aria-hidden="true"
                              className="absolute right-[3px] top-4 bottom-[-22px] w-px bg-[#E2E8F0]"
                            />
                          )}
                          {isEditing ? (
                            <input
                              type="text"
                              value={segmentTimeDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setSegmentTimeDraft(e.target.value)}
                              className="w-14 text-xs font-mono tabular-nums border border-[#CBD5E1] rounded px-1 py-0.5 bg-white"
                              title="Timestamp (MM:SS or seconds)"
                            />
                          ) : (
                            <span className="text-xs font-mono tabular-nums text-[#64748B]">
                              {formatSeconds(seg.start)}
                            </span>
                          )}
                          <span
                            aria-hidden="true"
                            className={`relative z-10 w-2 h-2 rounded-full ring-2 ring-white shrink-0 ${
                              isQuestion ? 'bg-[#DC2626]' : getSpeakerDotClass(seg.speakerId)
                            }`}
                          />
                        </div>

                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openSpeakerPopover(seg.speakerId);
                                }}
                                title="Click to assign or rename speaker"
                                className={`text-xs font-semibold hover:underline text-left truncate cursor-pointer ${getSpeakerColorClass(
                                  seg.speakerId
                                )}`}
                              >
                                {displayName}
                              </button>
                              {isQuestion && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#DC2626] bg-[#FEE2E2] border border-[#FECACA] rounded-md shrink-0">
                                  <HelpCircle className="w-3 h-3" />
                                  Question
                                </span>
                              )}
                              {isNewestRow && !isQuestion && (
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#1D4ED8] shrink-0">
                                  Latest
                                </span>
                              )}
                            </div>

                            <div
                              className="flex items-center gap-2.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {isQuestion && !isEditing && (
                                <button
                                  type="button"
                                  onClick={() => handleToggleQuestionCard(seg)}
                                  className="text-[11px] font-medium text-[#DC2626] hover:text-[#B91C1C] inline-flex items-center gap-0.5 cursor-pointer"
                                >
                                  <span>{isExpanded ? 'Hide Answer' : 'Answer'}</span>
                                  {isExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}

                              {!isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => startEditingSegment(seg)}
                                    className="text-[11px] text-[#64748B] hover:text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Delete transcript line"
                                    onClick={() => onDeleteSegment(seg.id)}
                                    className="text-[11px] text-[#94A3B8] hover:text-[#DC2626] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span className="hidden sm:inline">Delete</span>
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => commitSegmentEdit(seg)}
                                    className="text-[11px] font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingSegmentId(null)}
                                    className="text-[11px] text-[#64748B] hover:text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {isEditing ? (
                            <textarea
                              value={segmentTextDraft}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setSegmentTextDraft(e.target.value)}
                              rows={2}
                              className="w-full text-sm leading-relaxed bg-white border border-[#CBD5E1] rounded-md p-2 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                            />
                          ) : (
                            <p className="text-sm leading-relaxed text-[#0F172A]">{seg.text}</p>
                          )}

                          {isQuestion && !isExpanded && !isEditing && (
                            <p className="text-[11px] font-medium text-[#B91C1C]">
                              Click card to expand & auto-answer with OpenAI
                            </p>
                          )}

                          {isQuestion && renderExpandedQuestionAnswer(seg, false)}
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            )}

            {sortOrder === 'oldest' &&
              activeFilterTab === 'all' &&
              renderLiveTimelineNode(false)}
          </AnimatePresence>
        </div>
      </section>

      {/* Always-on-top Document Picture-in-Picture Portal (floats over external video windows) */}
      {pipWindow &&
        !pipWindow.closed &&
        createPortal(renderMiniWindowContent(true), pipWindow.document.body)}

      {/* In-App Floating Mini Window Fallback (when embedded iframe blocks Document PiP) */}
      {inAppMiniOpen &&
        !(pipWindow && !pipWindow.closed) &&
        typeof document !== 'undefined' &&
        createPortal(
          <motion.div
            initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="fixed bottom-5 left-5 z-40 w-[370px] max-w-[calc(100vw-2.5rem)] h-[400px] no-print"
          >
            {renderMiniWindowContent(false)}
          </motion.div>,
          document.body
        )}
    </>
  );
};
