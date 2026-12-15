import React, { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowRight, ChevronLeft, ChevronRight, Eye, X } from 'lucide-react';
import type { InputSourceType } from '../types/session';

import momSculptureImg from '../assets/images/why_mom_mono_1797172794147.jpg';
import lectureNotesImg from '../assets/images/why_lecture_mono_1797172794372.jpg';
import aiPipelineImg from '../assets/images/why_ai_mono_1797172796079.jpg';
import liveWaveImg from '../assets/images/why_live_mono_1797172794871.jpg';

interface CarouselSlide {
  id: string;
  indexLabel: string;
  audience: string;
  title: string;
  description: string;
  ctaLabel: string;
  sourceType: InputSourceType;
  image: string;
  imageAlt: string;
  highlights: Array<{ value: string; label: string }>;
  previewTitle: string;
  previewLines: string[];
}

const SLIDES: CarouselSlide[] = [
  {
    id: 'admin-mom',
    indexLabel: '01',
    audience: 'Administrative Assistants & Hosts',
    title: 'Minutes of the Meeting in One Click',
    description:
      'Turn live Google Meet, Zoom, or Teams calls into executive summaries, decisions made, action items with owners and deadlines, and open questions automatically.',
    ctaLabel: 'Start Meeting Session',
    sourceType: 'live',
    image: momSculptureImg,
    imageAlt:
      'Monochrome photograph of an executive assistant reviewing structured meeting notes beside a laptop in a modern boardroom',
    highlights: [
      { value: '1 Click', label: 'Full MoM Output' },
      { value: 'Global', label: 'Speaker Rename' },
      { value: '4 Formats', label: 'MD · TXT · JSON · PDF' },
    ],
    previewTitle: 'What You Get',
    previewLines: [
      'Executive summary and discussion points captured from the call',
      'Clear decisions list plus editable action-item owners & deadlines',
      'Open questions flagged for follow-up and one-click export',
    ],
  },
  {
    id: 'students-lectures',
    indexLabel: '02',
    audience: 'Students & Researchers',
    title: 'Short Notes from Lecture Recordings',
    description:
      'Upload MP4, MKV, MOV, WEBM, or MP3 recordings to extract chaptered topic summaries, concise revision notes, and clickable timestamps back to any explanation.',
    ctaLabel: 'Upload Lecture Recording',
    sourceType: 'upload',
    image: lectureNotesImg,
    imageAlt:
      'Monochrome photograph of a focused university student reviewing study notes with headphones at a library window desk',
    highlights: [
      { value: '7 Formats', label: 'Audio & Video Input' },
      { value: 'MM:SS', label: 'Clickable Chapters' },
      { value: 'Editable', label: 'Custom Study Notes' },
    ],
    previewTitle: 'Built for Study Review',
    previewLines: [
      'High-level lecture overview condensed into easy-to-scan takeaways',
      'Chapter breakdown with timestamps to jump directly to key moments',
      'Editable study sheet exportable to Markdown or PDF',
    ],
  },
  {
    id: 'integrated-ai',
    indexLabel: '03',
    audience: 'Zero Copy-Paste AI Workflow',
    title: 'Built-In AI Without Prompt Pasting',
    description:
      'No exporting raw transcripts or pasting walls of text into external AI chats. Check off MoM, Timeline, Video Summary, or Custom Notes inside one workspace.',
    ctaLabel: 'Import Existing Transcript',
    sourceType: 'manual',
    image: aiPipelineImg,
    imageAlt:
      'Monochrome photograph of a clean architectural desk with a laptop, studio microphone, and dark notebook',
    highlights: [
      { value: '4 Modes', label: 'Selectable Outputs' },
      { value: '0 Tabs', label: 'No External Chat' },
      { value: 'Auto-Save', label: 'Persistent Workspace' },
    ],
    previewTitle: 'Selectable Output Modes',
    previewLines: [
      'Minutes of Meeting, Topic Timeline, Video Summary, or Custom Notes',
      'Choose any combination before or after transcription completes',
      'Zero switching tabs or copying transcripts into external prompts',
    ],
  },
  {
    id: 'realtime-editing',
    indexLabel: '04',
    audience: 'Fast, Reliable & Live Editable',
    title: 'Real-Time Transcript & Manual Tweaks',
    description:
      'Watch speech stream live during active calls, assign real names to speaker tags across every line at once, and refine any sentence or timestamp in real time.',
    ctaLabel: 'Launch Live Capture',
    sourceType: 'live',
    image: liveWaveImg,
    imageAlt:
      'Monochrome photograph of a meeting host speaking on a live video call with a desk microphone and laptop',
    highlights: [
      { value: '5s Slices', label: 'Live Audio Stream' },
      { value: '1-Click', label: 'Speaker Mapping' },
      { value: 'Inline', label: 'Real-Time Editing' },
    ],
    previewTitle: 'Live Workspace Controls',
    previewLines: [
      'Real-time transcript feed with start and end timestamps per line',
      'Global 1-click speaker assignment across every matching utterance',
      'Inline text edits with automatic saving across transcript and notes',
    ],
  },
  {
    id: 'live-question-radar',
    indexLabel: '05',
    audience: 'For "Totally Focused" Students 😉',
    title: 'Live Question Radar & Instant OpenAI Answers',
    description:
      'Zoned out during a 90-minute lecture and suddenly the professor calls your name? 😉 Blinking red Question Tracking flags every question live—click once for a fast OpenAI answer before anyone notices.',
    ctaLabel: 'Save My GPA Now',
    sourceType: 'live',
    image: lectureNotesImg,
    imageAlt:
      'Monochrome photograph of a university student wearing headphones at a desk, silently rescued by live lecture notes',
    highlights: [
      { value: 'Red Alert', label: 'Live Question Radar' },
      { value: '1 Click', label: 'Fast OpenAI Answer' },
      { value: 'Mini Float', label: 'Stealth Class Mode' },
    ],
    previewTitle: 'Lecture Survival Kit 😉',
    previewLines: [
      'Toggle Track Questions to spotlight spoken questions with a blinking red border',
      'Click any red Question card to auto-generate a crisp, bolded OpenAI reply',
      'Pop out the Float Mini window over your class stream and look 100% locked in',
    ],
  },
];

interface WhyMinutlyCarouselProps {
  onStartSession: (sourceType: InputSourceType) => void;
  onOpenSetup: () => void;
  setupUnlocked?: boolean;
}

export const WhyMinutlyCarousel: React.FC<WhyMinutlyCarouselProps> = ({
  onStartSession,
  onOpenSetup,
  setupUnlocked = false,
}) => {
  // Unbounded virtual index allows physical sliding in both directions across wrap boundaries
  const [virtualIndex, setVirtualIndex] = useState(0);
  const [inspectingId, setInspectingId] = useState<string | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const shouldReduceMotion = useReducedMotion();

  const total = SLIDES.length;
  const activeIndex = ((virtualIndex % total) + total) % total;
  const activeSlide = SLIDES[activeIndex];

  const handlePrev = useCallback(() => {
    setInspectingId(null);
    setVirtualIndex((v) => v - 1);
  }, []);

  const handleNext = useCallback(() => {
    setInspectingId(null);
    setVirtualIndex((v) => v + 1);
  }, []);

  const goToSlide = useCallback(
    (targetIdx: number) => {
      setInspectingId(null);
      let delta = targetIdx - activeIndex;
      if (delta > total / 2) delta -= total;
      if (delta < -total / 2) delta += total;
      if (delta !== 0) {
        setVirtualIndex((v) => v + delta);
      }
    },
    [activeIndex, total]
  );

  // Auto-advance every 3 seconds unless hovered, inspecting details, or reduced-motion is preferred
  useEffect(() => {
    if (isHovered || inspectingId !== null || shouldReduceMotion) return;
    const timer = window.setInterval(() => {
      setVirtualIndex((v) => v + 1);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [isHovered, inspectingId, shouldReduceMotion, virtualIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') handlePrev();
      if (e.key === 'ArrowRight') handleNext();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePrev, handleNext]);

  const visibleOffsets = [-2, -1, 0, 1, 2];

  return (
    <section
      aria-label="Why Minutly"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-12 sm:py-14 border-t border-[#E2E8F0]"
    >
      {/* Centered Editorial Heading */}
      <div className="text-center space-y-2 max-w-2xl mx-auto mb-6 sm:mb-8">
        <div className="text-xs font-medium text-[#475569] flex items-center justify-center gap-2">
          <span className="font-mono text-[#1D4ED8]">{activeSlide.indexLabel}</span>
          <span aria-hidden="true">·</span>
          <span>Why Minutly</span>
        </div>
        <h2 className="text-[clamp(1.65rem,3vw,2.35rem)] font-bold tracking-tight text-[#0F172A]">
          Built for meetings, lectures, and instant notes
        </h2>
      </div>

      {/* Continuous Physical Sliding Deck Stage (pauses on hover) */}
      <div
        className="relative overflow-hidden py-4 sm:py-6"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {/* Desktop Side Circular Controls */}
        <button
          type="button"
          onClick={handlePrev}
          aria-label="Previous slide"
          className="hidden md:flex absolute left-4 lg:left-[calc(50%-430px)] top-1/2 -translate-y-1/2 z-30 w-10 h-10 rounded-full bg-[#0F172A] text-white shadow-lg hover:bg-[#1E293B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] items-center justify-center transition-transform duration-150 hover:scale-105 cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={handleNext}
          aria-label="Next slide"
          className="hidden md:flex absolute right-4 lg:right-[calc(50%-430px)] top-1/2 -translate-y-1/2 z-30 w-10 h-10 rounded-full bg-[#0F172A] text-white shadow-lg hover:bg-[#1E293B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] items-center justify-center transition-transform duration-150 hover:scale-105 cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        {/* Track Container */}
        <div className="relative mx-auto w-full max-w-[780px] h-[485px] sm:h-[510px] md:h-[348px]">
          {visibleOffsets.map((offset) => {
            const vIdx = virtualIndex + offset;
            const slideIdx = ((vIdx % total) + total) % total;
            const slide = SLIDES[slideIdx];
            const isCenter = offset === 0;
            const isAdjacent = Math.abs(offset) === 1;
            const isInspecting = inspectingId === `${vIdx}`;

            return (
              <motion.div
                key={vIdx}
                initial={false}
                animate={{
                  x: `${offset * 62}%`,
                  scale: isCenter ? 1 : isAdjacent ? 0.83 : 0.72,
                  opacity: isCenter ? 1 : isAdjacent ? 0.52 : 0,
                  zIndex: isCenter ? 20 : isAdjacent ? 10 : 1,
                }}
                transition={
                  shouldReduceMotion
                    ? { duration: 0.01 }
                    : {
                        type: 'spring',
                        stiffness: 240,
                        damping: 27,
                        mass: 0.9,
                      }
                }
                drag={isCenter ? 'x' : false}
                dragConstraints={{ left: 0, right: 0 }}
                dragElastic={0.14}
                onDragEnd={(_, info) => {
                  if (!isCenter) return;
                  if (info.offset.x < -55 || info.velocity.x < -280) {
                    handleNext();
                  } else if (info.offset.x > 55 || info.velocity.x > 280) {
                    handlePrev();
                  }
                }}
                onClick={() => {
                  if (offset === -1) handlePrev();
                  if (offset === 1) handleNext();
                }}
                style={{ originY: 0.5 }}
                className={`absolute inset-0 bg-white border border-[#E2E8F0] rounded-[28px] p-3.5 sm:p-4 select-none ${
                  isCenter
                    ? 'shadow-[0_24px_60px_-20px_rgba(15,23,42,0.13)] cursor-grab active:cursor-grabbing'
                    : isAdjacent
                      ? 'shadow-sm cursor-pointer hidden md:block'
                      : 'pointer-events-none hidden md:block'
                }`}
              >
                <div className="h-full flex flex-col md:grid md:grid-cols-12 md:grid-rows-1 gap-4 md:gap-5 items-stretch">
                  {/* Left Sculpted Visual Frame (Centered & Flush) */}
                  <div className="w-full h-[196px] sm:h-[220px] md:h-full md:col-span-5 min-h-0 rounded-[20px] overflow-hidden bg-[#1E242B] relative shrink-0">
                    {failedImages[slide.id] ? (
                      <div className="w-full h-full bg-gradient-to-br from-[#1E242B] via-[#111827] to-[#0F172A] flex flex-col items-center justify-center p-6 text-center text-white/80">
                        <span className="text-xs font-mono text-white/60">{slide.indexLabel}</span>
                        <span className="text-sm font-semibold mt-1">{slide.audience}</span>
                      </div>
                    ) : (
                      <img
                        src={slide.image}
                        alt={slide.imageAlt}
                        draggable={false}
                        referrerPolicy="no-referrer"
                        onError={() => setFailedImages((prev) => ({ ...prev, [slide.id]: true }))}
                        className="w-full h-full object-cover object-center block pointer-events-none"
                      />
                    )}
                  </div>

                  {/* Right Content Column */}
                  <div className="flex-1 min-h-0 md:col-span-7 py-0.5 md:py-2 md:pr-2 flex flex-col justify-between gap-3">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-xs font-medium text-[#475569] min-w-0">
                          <img
                            src="/assets/aistudio/Gemini_Generated_Image_arme5marme5marme_61f35093.jpeg"
                            alt=""
                            draggable={false}
                            className="w-4 h-4 object-contain mix-blend-multiply shrink-0"
                          />
                          <span className="truncate">{slide.audience}</span>
                        </div>

                        {isCenter && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectingId(isInspecting ? null : `${vIdx}`);
                            }}
                            className="text-xs font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {isInspecting ? (
                              <>
                                <X className="w-3.5 h-3.5" />
                                Close
                              </>
                            ) : (
                              <>
                                <Eye className="w-3.5 h-3.5" />
                                Details
                              </>
                            )}
                          </button>
                        )}
                      </div>

                      {isInspecting ? (
                        <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl p-3.5 space-y-2">
                          <div className="text-xs font-semibold text-[#0F172A]">
                            {slide.previewTitle}
                          </div>
                          <ul className="space-y-1 text-xs text-[#475569]">
                            {slide.previewLines.map((line) => (
                              <li key={line} className="leading-relaxed">
                                {line}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <>
                          <h3 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0F172A] leading-snug">
                            {slide.title}
                          </h3>
                          <p className="text-sm text-[#475569] leading-relaxed line-clamp-3">
                            {slide.description}
                          </p>
                        </>
                      )}

                      {isCenter && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStartSession(slide.sourceType);
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F172A] hover:text-[#1D4ED8] underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {slide.ctaLabel}
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Bottom Grounded Highlights Strip */}
                    <div className="grid grid-cols-3 gap-4 pt-3.5 border-t border-[#F1F5F9]">
                      {slide.highlights.map((item) => (
                        <div key={item.label} className="min-w-0">
                          <div className="text-base sm:text-lg font-bold tracking-tight text-[#0F172A] tabular-nums truncate">
                            {item.value}
                          </div>
                          <div className="text-[11px] text-[#64748B] truncate">{item.label}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Pagination Indicators + Mobile Arrows + Action */}
      <div className="mt-4 flex flex-col items-center gap-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handlePrev}
            aria-label="Previous slide"
            className="md:hidden w-8 h-8 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#0F172A] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2" role="tablist" aria-label="Why Minutly slides">
            {SLIDES.map((slide, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={slide.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`Slide ${idx + 1}: ${slide.title}`}
                  onClick={() => goToSlide(idx)}
                  className={`h-1.5 rounded-full transition-[width,background-color] duration-200 cursor-pointer ${
                    isActive ? 'w-7 bg-[#1D4ED8]' : 'w-2 bg-[#CBD5E1] hover:bg-[#94A3B8]'
                  }`}
                />
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleNext}
            aria-label="Next slide"
            className="md:hidden w-8 h-8 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#0F172A] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {setupUnlocked ? (
          <button
            type="button"
            onClick={onOpenSetup}
            className="px-6 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] shadow-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Explore Architecture & Setup
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onStartSession(activeSlide.sourceType)}
            className="px-6 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] shadow-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer"
          >
            {activeSlide.ctaLabel}
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </section>
  );
};
