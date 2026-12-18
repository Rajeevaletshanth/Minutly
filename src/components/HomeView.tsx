import React, { useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  FileAudio,
  FileCheck2,
  FileText,
  Monitor,
  Play,
} from 'lucide-react';
import type { InputSourceType } from '../types/session';
import { WhyMinutlyCarousel } from './WhyMinutlyCarousel';
import { parseJsonSafe } from '../lib/api';
import {
  FaqSection,
  LocalDesktopComingSoonSection,
  TestimonialsSection,
} from './HomeSections';
import heroAbstractBg from '../assets/images/minutly_hero_abstract_bg_1797146512388.jpg';

interface ToastPayload {
  title: string;
  description?: string;
  variant?: 'success' | 'info';
}

interface HomeViewProps {
  onStartSession: (sourceType?: InputSourceType) => void;
  onOpenWorkspace: () => void;
  onOpenSetup: () => void;
  hasExistingSessions: boolean;
  setupUnlocked: boolean;
  onShowToast: (toast: ToastPayload) => void;
}

type OutputPreviewId = 'mom' | 'lecture' | 'timeline';

interface OutputPreviewTab {
  id: OutputPreviewId;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
  sourceType: InputSourceType;
  ctaLabel: string;
  headline: string;
  description: string;
}

const OUTPUT_PREVIEWS: OutputPreviewTab[] = [
  {
    id: 'mom',
    label: 'Minutes of Meeting',
    shortLabel: 'MoM',
    Icon: FileCheck2,
    sourceType: 'live',
    ctaLabel: 'Generate MoM',
    headline: 'Structured decisions, owners, and summaries in one click',
    description:
      'Turns meetings into an executive summary, key discussion points, agreed decisions, owner-assigned action items, and open follow-ups—editable inline.',
  },
  {
    id: 'lecture',
    label: 'Lecture Notes',
    shortLabel: 'Lectures',
    Icon: BookOpen,
    sourceType: 'upload',
    ctaLabel: 'Summarize Lecture',
    headline: 'Short revision notes & emergency cold-call rescues 😉',
    description:
      'Condenses long lectures into crisp study sheets and clickable chapters—plus live Question Tracking flags professor questions in red so OpenAI can rescue a daydreaming student in one click.',
  },
  {
    id: 'timeline',
    label: 'Topic Timeline',
    shortLabel: 'Timeline',
    Icon: Clock,
    sourceType: 'manual',
    ctaLabel: 'Build Timeline',
    headline: 'Timestamped chapters you can click to jump straight to context',
    description:
      'Maps every topic shift chronologically with exact timestamps so you can click any milestone to highlight and jump right to that moment in the transcript.',
  },
];

const HERO_LAUNCH_MODES: Array<{
  id: InputSourceType;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
  ctaLabel: string;
}> = [
  { id: 'live', label: 'Live Call', shortLabel: 'Live', Icon: Monitor, ctaLabel: 'Start Live Capture' },
  {
    id: 'upload',
    label: 'Audio & Video',
    shortLabel: 'Media',
    Icon: FileAudio,
    ctaLabel: 'Upload Recording',
  },
  {
    id: 'manual',
    label: 'Transcript',
    shortLabel: 'Text',
    Icon: FileText,
    ctaLabel: 'Import Transcript',
  },
];

export const HomeView: React.FC<HomeViewProps> = ({
  onStartSession,
  onOpenWorkspace,
  onOpenSetup,
  hasExistingSessions,
  setupUnlocked,
  onShowToast,
}) => {
  const [selectedMode, setSelectedMode] = useState<InputSourceType>('live');
  const [selectedPreview, setSelectedPreview] = useState<OutputPreviewId>('mom');
  const [isHeroVideoPlaying, setIsHeroVideoPlaying] = useState(false);
  const [hasStartedHeroVideo, setHasStartedHeroVideo] = useState(false);
  const [bgImgFailed, setBgImgFailed] = useState(false);
  const heroVideoRef = useRef<HTMLVideoElement | null>(null);

  const handlePlayHeroVideo = () => {
    const video = heroVideoRef.current;
    if (!video) return;
    if (video.ended) {
      video.currentTime = 0;
    }
    setHasStartedHeroVideo(true);
    void video.play();
  };

  // Footer newsletter state
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterError, setNewsletterError] = useState<string | null>(null);
  const [submittingNewsletter, setSubmittingNewsletter] = useState(false);
  const [subscribedEmail, setSubscribedEmail] = useState<string | null>(null);

  const shouldReduceMotion = useReducedMotion();

  const activeLaunch =
    HERO_LAUNCH_MODES.find((m) => m.id === selectedMode) || HERO_LAUNCH_MODES[0];
  const activePreview =
    OUTPUT_PREVIEWS.find((p) => p.id === selectedPreview) || OUTPUT_PREVIEWS[0];

  const handleNewsletterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newsletterEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setNewsletterError('Enter a valid email address.');
      return;
    }

    setNewsletterError(null);
    setSubmittingNewsletter(true);
    try {
      const res = await fetch('/api/newsletter/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleaned }),
      });
      const data = await parseJsonSafe<{
        subscriber?: { email?: string };
        alreadySubscribed?: boolean;
        error?: string;
      }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not save subscription.');
      }
      const savedEmail = data.subscriber?.email || cleaned;
      setSubscribedEmail(savedEmail);
      setNewsletterEmail('');
      onShowToast({
        title: data.alreadySubscribed
          ? 'Already subscribed'
          : 'Subscribed to Minutly updates',
        description: data.alreadySubscribed
          ? `${savedEmail} is already registered on the product newsletter.`
          : `${savedEmail} has been added to our product newsletter.`,
        variant: 'success',
      });
    } catch (err) {
      setNewsletterError((err as Error).message || 'Subscription failed. Please retry.');
    } finally {
      setSubmittingNewsletter(false);
    }
  };

  return (
    <div className="bg-[#F8FAFC] text-[#0F172A]">
      {/* High-End Editorial Hero Section with Clean Monochrome Abstract Backdrop */}
      <section className="relative overflow-hidden border-b border-[#E2E8F0]">
        {/* Monochrome Abstract Architectural Wave Background */}
        {!bgImgFailed && (
          <div aria-hidden="true" className="absolute inset-0 pointer-events-none select-none">
            <img
              src={heroAbstractBg}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setBgImgFailed(true)}
              className="w-full h-full object-cover object-right opacity-90"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#F8FAFC]/95 via-[#F8FAFC]/75 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-[#F8FAFC] to-transparent" />
          </div>
        )}

        <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-8 sm:pt-12 pb-12 sm:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
            {/* Left Column: Proposition & Mode Launcher */}
            <div className="lg:col-span-6 flex flex-col justify-between py-2 space-y-8">
              <div className="space-y-5">
                <div className="flex items-center gap-2 text-xs font-medium text-[#475569]">
                  <img
                    src="/assets/aistudio/Gemini_Generated_Image_arme5marme5marme_61f35093.jpeg"
                    alt=""
                    className="w-4 h-4 object-contain mix-blend-multiply shrink-0"
                  />
                  <span>Meeting & Media Intelligence</span>
                </div>

                <h1 className="text-[clamp(1.8rem,3.1vw,2.75rem)] font-bold tracking-tight leading-[1.12] text-[#0F172A] max-w-lg">
                  From spoken conversations to crisp, editable notes.
                </h1>

                <p className="text-sm sm:text-base text-[#475569] leading-relaxed max-w-lg">
                  Capture live calls, upload lecture recordings, or drop in raw transcripts. Built-in
                  AI structures Minutes of Meeting, timelines, and study summaries with instant
                  inline editing.
                </p>

                {/* Input Mode Selector + Primary CTA */}
                <div className="pt-1 space-y-4">
                  <div
                    className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 bg-white/95 backdrop-blur-sm border border-[#E2E8F0] rounded-full w-full sm:w-auto"
                    role="tablist"
                    aria-label="Choose session input mode"
                  >
                    {HERO_LAUNCH_MODES.map((mode) => {
                      const isSelected = mode.id === selectedMode;
                      const ModeIcon = mode.Icon;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          onClick={() => setSelectedMode(mode.id)}
                          className={`px-2.5 sm:px-3.5 py-2 sm:py-1.5 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                            isSelected
                              ? 'bg-[#0F172A] text-white'
                              : 'text-[#475569] hover:text-[#0F172A]'
                          }`}
                        >
                          <ModeIcon className="w-3.5 h-3.5 shrink-0" />
                          <span className="sm:hidden">{mode.shortLabel}</span>
                          <span className="hidden sm:inline">{mode.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() => onStartSession(activeLaunch.id)}
                      className="px-6 py-3 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] shadow-md transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer"
                    >
                      {activeLaunch.ctaLabel}
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>

                    {hasExistingSessions && (
                      <button
                        type="button"
                        onClick={onOpenWorkspace}
                        className="px-5 py-2.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Open Workspace
                      </button>
                    )}

                    {setupUnlocked && (
                      <button
                        type="button"
                        onClick={onOpenSetup}
                        className="text-xs font-medium text-[#475569] hover:text-[#0F172A] underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Architecture & Setup
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Grounded Capability Summary Strip */}
              <div className="grid grid-cols-3 gap-6 pt-6 border-t border-[#E2E8F0]/90">
                <div>
                  <div className="text-lg font-bold tracking-tight text-[#0F172A] tabular-nums">
                    1 Click
                  </div>
                  <div className="text-xs text-[#64748B]">MoM & Lecture Notes</div>
                </div>
                <div>
                  <div className="text-lg font-bold tracking-tight text-[#0F172A] tabular-nums">
                    Zero
                  </div>
                  <div className="text-xs text-[#64748B]">External Prompt Pasting</div>
                </div>
                <div>
                  <div className="text-lg font-bold tracking-tight text-[#0F172A]">
                    Local PC
                  </div>
                  <div className="text-xs text-[#64748B]">Desktop App Coming Soon</div>
                </div>
              </div>
            </div>

            {/* Right Column: Dynamic Visual + Concise Output Mode Overview */}
            <div className="lg:col-span-6">
              <div className="h-full bg-white/95 backdrop-blur-sm border border-[#E2E8F0] rounded-[28px] p-3.5 sm:p-4 shadow-[0_24px_60px_-20px_rgba(15,23,42,0.12)] flex flex-col justify-between gap-4 overflow-hidden">
                {/* Persistent Hero Walkthrough Video (shows custom thumbnail + play button until clicked) */}
                <div className="rounded-[20px] overflow-hidden bg-[#11151B] aspect-video relative">
                  <video
                    ref={heroVideoRef}
                    src="/assets/aistudio/minutly_video_f4f28a4b.mp4"
                    poster="/assets/aistudio/Gemini_Generated_Image_n45hxtn45hxtn45h_643e4ed7.jpeg"
                    playsInline
                    preload="metadata"
                    controls={isHeroVideoPlaying}
                    onPlay={() => {
                      setHasStartedHeroVideo(true);
                      setIsHeroVideoPlaying(true);
                    }}
                    onPause={() => setIsHeroVideoPlaying(false)}
                    onEnded={() => {
                      setIsHeroVideoPlaying(false);
                      setHasStartedHeroVideo(false);
                    }}
                    className="w-full h-full object-cover"
                  />

                  {!isHeroVideoPlaying && (
                    <button
                      type="button"
                      onClick={handlePlayHeroVideo}
                      aria-label="Play Minutly video"
                      className="absolute inset-0 flex items-center justify-center cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                    >
                      {!hasStartedHeroVideo && (
                        <img
                          src="/assets/aistudio/Gemini_Generated_Image_n45hxtn45hxtn45h_643e4ed7.jpeg"
                          alt="Meetings to Clarity — Minutly video thumbnail"
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      )}
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 bg-black/20 group-hover:bg-black/30 transition-colors"
                      />
                      <span className="relative z-10 w-16 h-16 rounded-full bg-white text-[#0F172A] shadow-[0_12px_32px_rgba(0,0,0,0.38)] flex items-center justify-center transition-transform duration-150 group-hover:scale-105">
                        <Play className="w-6 h-6 fill-[#0F172A] ml-0.5" />
                      </span>
                    </button>
                  )}
                </div>

                {/* Output Mode Tabs & Simple Description */}
                <div className="px-1.5 pb-1 flex-1 flex flex-col justify-between space-y-4">
                  <div
                    className="grid grid-cols-3 items-center gap-1 p-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-full w-full"
                    role="tablist"
                    aria-label="Explore Minutly output modes"
                  >
                    {OUTPUT_PREVIEWS.map((tab) => {
                      const isActive = tab.id === selectedPreview;
                      const TabIcon = tab.Icon;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => setSelectedPreview(tab.id)}
                          className={`px-2 sm:px-3 py-1.5 text-[11px] font-medium rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                            isActive
                              ? 'bg-[#0F172A] text-white'
                              : 'text-[#475569] hover:text-[#0F172A]'
                          }`}
                        >
                          <TabIcon className="w-3.5 h-3.5 shrink-0" />
                          <span className="sm:hidden">{tab.shortLabel}</span>
                          <span className="hidden sm:inline truncate">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={activePreview.id}
                      initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="space-y-2.5 pt-0.5"
                    >
                      <h2 className="text-base font-bold tracking-tight text-[#0F172A]">
                        {activePreview.headline}
                      </h2>
                      <p className="text-sm text-[#475569] leading-relaxed">
                        {activePreview.description}
                      </p>
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => onStartSession(activePreview.sourceType)}
                          className="text-xs font-semibold text-[#0F172A] hover:text-[#1D4ED8] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {activePreview.ctaLabel}
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Why Minutly Carousel */}
      <WhyMinutlyCarousel
        onStartSession={(sourceType) => onStartSession(sourceType)}
        onOpenSetup={onOpenSetup}
        setupUnlocked={setupUnlocked}
      />

      {/* Local Security & Upcoming Desktop Edition */}
      <LocalDesktopComingSoonSection />

      {/* Testimonials */}
      <TestimonialsSection />

      {/* Common Questions / FAQ */}
      <FaqSection />

      {/* Quiet Editorial Footer with Newsletter */}
      <footer className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-12 border-t border-[#E2E8F0] space-y-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-6 space-y-2">
            <div className="h-7 w-[104px] overflow-hidden flex items-center justify-center">
              <img
                src="/assets/aistudio/Gemini_Generated_Image_x9hpl3x9hpl3x9hp_ae7e73c1.jpeg"
                alt="Minutly"
                className="w-[120px] max-w-none h-auto shrink-0 mix-blend-multiply"
              />
            </div>
            <p className="text-xs text-[#475569] max-w-sm leading-relaxed">
              Release updates, offline desktop build notices, and workflow tips delivered
              occasionally—no spam.
            </p>
          </div>

          <div id="footer-newsletter" className="lg:col-span-6 lg:flex lg:justify-end">
            <div className="w-full max-w-md space-y-2">
              <div className="text-xs font-semibold text-[#0F172A]">Product Newsletter</div>
              {subscribedEmail ? (
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-white border border-[#E2E8F0] rounded-full text-xs text-[#0F172A]">
                  <span className="inline-flex items-center gap-2 truncate">
                    <Check className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                    <span className="truncate">
                      Subscribed for updates ({subscribedEmail})
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSubscribedEmail(null)}
                    className="text-[#475569] hover:text-[#0F172A] underline shrink-0 cursor-pointer"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <form onSubmit={handleNewsletterSubmit} className="flex items-center gap-2">
                  <input
                    id="newsletter-email-input"
                    type="email"
                    value={newsletterEmail}
                    disabled={submittingNewsletter}
                    onChange={(e) => {
                      setNewsletterEmail(e.target.value);
                      if (newsletterError) setNewsletterError(null);
                    }}
                    placeholder="you@company.com"
                    aria-label="Email address for Minutly newsletter"
                    className="flex-1 min-w-0 px-4 py-2.5 text-xs bg-white border border-[#E2E8F0] rounded-full text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={submittingNewsletter}
                    className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                  >
                    {submittingNewsletter ? 'Subscribing...' : 'Subscribe'}
                  </button>
                </form>
              )}
              {newsletterError && (
                <p className="text-[11px] text-[#DC2626] pl-2">{newsletterError}</p>
              )}
            </div>
          </div>
        </div>

        <div className="pt-6 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-4 text-xs text-[#64748B]">
          <span>Minutly · Meeting & Media Intelligence</span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onStartSession('live')}
              className="hover:text-[#0F172A] cursor-pointer"
            >
              New Session
            </button>
            <button
              type="button"
              onClick={onOpenWorkspace}
              className="hover:text-[#0F172A] cursor-pointer"
            >
              Workspace
            </button>
            {setupUnlocked && (
              <button
                type="button"
                onClick={onOpenSetup}
                className="hover:text-[#0F172A] cursor-pointer"
              >
                Architecture & Setup
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
};
