import React, { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, ChevronDown, Clock, ShieldCheck } from 'lucide-react';

interface DesktopTarget {
  id: 'windows' | 'macos' | 'linux';
  label: string;
  spec: string;
}

const DESKTOP_TARGETS: DesktopTarget[] = [
  { id: 'windows', label: 'Windows', spec: '.exe · Win 10/11' },
  { id: 'macos', label: 'macOS', spec: '.dmg · Apple Silicon & Intel' },
  { id: 'linux', label: 'Linux', spec: '.AppImage · x64' },
];

export const LocalDesktopComingSoonSection: React.FC = () => {
  const scrollToNewsletter = () => {
    const el = document.getElementById('footer-newsletter');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => {
      document.getElementById('newsletter-email-input')?.focus();
    }, 350);
  };

  return (
    <section
      id="desktop-edition"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-12 sm:py-14 border-t border-[#E2E8F0]"
    >
      <div className="mb-8 space-y-2 max-w-2xl">
        <div className="text-xs font-medium text-[#475569] flex items-center gap-2">
          <span className="font-mono text-[#1D4ED8]">02</span>
          <span aria-hidden="true">·</span>
          <span>Local PC Edition</span>
          <span aria-hidden="true">·</span>
          <span>Coming Soon</span>
        </div>
        <h2 className="text-[clamp(1.75rem,3vw,2.35rem)] font-bold tracking-tight text-[#0F172A]">
          Run the complete software inside your own PC
        </h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Data Security & Upcoming Cross-Platform Desktop Builds */}
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-[28px] p-7 sm:p-8 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
              <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
              <span>Your data stays stored securely on your machine</span>
            </div>

            <h3 className="text-2xl font-bold tracking-tight text-[#0F172A]">
              Complete local PC edition, coming soon
            </h3>

            <p className="text-sm text-[#475569] leading-relaxed">
              If information security and confidentiality come first, we are packing the full
              Minutly software to run directly inside your own computer. Every transcript, audio
              recording, and meeting summary stays on your local drive with zero mandatory cloud
              uploads.
            </p>
          </div>

          <div className="space-y-3 pt-2">
            <div className="text-xs font-medium text-[#475569] flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>Planned desktop targets — Coming Soon</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {DESKTOP_TARGETS.map((target) => (
                <div
                  key={target.id}
                  className="px-4 py-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] text-left flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#0F172A] whitespace-nowrap">
                      {target.label}
                    </div>
                    <div className="text-[11px] text-[#64748B] truncate">{target.spec}</div>
                  </div>
                  <span className="text-[11px] font-medium text-[#1D4ED8] whitespace-nowrap shrink-0">
                    Soon
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Standalone Desktop Release — Coming Soon */}
        <div className="lg:col-span-5 bg-[#161B22] text-white rounded-[28px] p-7 sm:p-8 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="text-xs font-medium text-slate-300">
              Standalone Desktop Package
            </div>

            <div className="flex items-baseline gap-2.5">
              <span className="text-3xl sm:text-4xl font-bold tracking-tight">
                Coming Soon
              </span>
              <span className="text-xs text-slate-300">Windows, macOS &amp; Linux</span>
            </div>

            <p className="text-sm text-slate-300 leading-relaxed">
              We are packaging the complete Minutly workspace—live call capture, recording
              transcription, real-time editing, and one-click notes—into an offline-first package
              for your own computer.
            </p>

            <ul className="space-y-2.5 pt-2 text-xs text-slate-200">
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-white shrink-0" />
                <span>Local audio, video &amp; live call capture on your machine</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-white shrink-0" />
                <span>Minutes of Meeting, timelines, lecture notes &amp; custom prompts</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-white shrink-0" />
                <span>100% local PC storage for Windows, macOS &amp; Linux</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-white shrink-0" />
                <span>Markdown, JSON, TXT &amp; PDF export included</span>
              </li>
            </ul>
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={scrollToNewsletter}
              className="w-full py-3 px-5 rounded-full bg-white text-[#0F172A] hover:bg-slate-100 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Notify Me on Release
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

interface TestimonialItem {
  quote: string;
  name: string;
  initials: string;
  role: string;
  organization: string;
}

const TESTIMONIALS: TestimonialItem[] = [
  {
    quote:
      'Before Minutly, I spent two hours every Friday formatting notes from executive syncs. Now I assign speaker names in one click and export the full Minutes of Meeting in under a minute.',
    name: 'Hannah Lindqvist',
    initials: 'HL',
    role: 'Executive Administrative Assistant',
    organization: 'Nordvik Logistics',
  },
  {
    quote:
      'Not gonna lie, I completely zoned out in the back row during an 8 a.m. lecture and suddenly heard my prof say my name. 😉 Thank goodness Minutly’s live question tracker was running—clicked the flagged question, skimmed the quick answer before unmuting, and actually got a "great point" from the prof.',
    name: 'Jordan Kim',
    initials: 'JK',
    role: 'B.S. Computer Engineering (Professional Daydreamer)',
    organization: 'Georgia Tech',
  },
  {
    quote:
      'Ninety-minute systems lectures used to pile up before exams. Dropping recordings into Minutly gives me clean short notes and clickable timestamps that jump straight back to complex proofs.',
    name: 'Devon Patel',
    initials: 'DP',
    role: 'M.S. Computer Science Student',
    organization: 'University of Waterloo',
  },
  {
    quote:
      'Having the AI inside the workspace where we edit transcripts eliminated external prompt pasting—and packing the full software on our laptops kept our compliance team completely at ease.',
    name: 'Claire Beaumont',
    initials: 'CB',
    role: 'Operations Lead',
    organization: 'Atelier Fieldwork',
  },
  {
    quote:
      'Client architecture reviews move fast across four time zones. Running Minutly live captures every speaker accurately, and one-click PDF export lets me circulate decisions before people leave the call.',
    name: 'Marcus Chen',
    initials: 'MC',
    role: 'Principal Product Manager',
    organization: 'Kestrel Cloud',
  },
  {
    quote:
      'Medical terminology in seminar recordings used to break generic summarizers. Editing transcript lines inline and regenerating short study sheets right inside the same screen saves me hours every week.',
    name: 'Sofia Alvarez',
    initials: 'SA',
    role: 'Second-Year Medical Student',
    organization: 'McGill University',
  },
  {
    quote:
      'Our board coordinators run live and recorded syncs in seconds—speaker labels map across the entire session in one click, and action items with clear owners and deadlines export straight to PDF.',
    name: 'David Okafor',
    initials: 'DO',
    role: 'Chief of Staff',
    organization: 'Meridian Civic Partners',
  },
];

export const TestimonialsSection: React.FC = () => {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  const pointerStartX = React.useRef<number | null>(null);
  const shouldReduceMotion = useReducedMotion();

  React.useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const visibleCount = isDesktop ? 3 : 1;
  const maxIndex = Math.max(0, TESTIMONIALS.length - visibleCount);
  const clampedIndex = Math.min(activeIndex, maxIndex);

  const handlePrev = () => {
    setActiveIndex((prev) => (prev <= 0 ? maxIndex : prev - 1));
  };

  const handleNext = () => {
    setActiveIndex((prev) => (prev >= maxIndex ? 0 : prev + 1));
  };

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 py-12 sm:py-14 border-t border-[#E2E8F0]">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <div className="text-xs font-medium text-[#475569] flex items-center gap-2">
            <span className="font-mono text-[#1D4ED8]">03</span>
            <span aria-hidden="true">·</span>
            <span>Testimonials</span>
          </div>
          <h2 className="text-[clamp(1.75rem,3vw,2.35rem)] font-bold tracking-tight text-[#0F172A]">
            Used daily by coordinators, hosts, and students
          </h2>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handlePrev}
            aria-label="Previous testimonials"
            className="w-9 h-9 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#0F172A] hover:text-white hover:border-[#0F172A] transition-colors flex items-center justify-center cursor-pointer"
          >
            <ChevronDown className="w-4 h-4 rotate-90" />
          </button>
          <button
            type="button"
            onClick={handleNext}
            aria-label="Next testimonials"
            className="w-9 h-9 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#0F172A] hover:text-white hover:border-[#0F172A] transition-colors flex items-center justify-center cursor-pointer"
          >
            <ChevronDown className="w-4 h-4 -rotate-90" />
          </button>
        </div>
      </div>

      <div
        className="overflow-hidden -mx-2.5 select-none"
        onPointerDown={(e) => {
          pointerStartX.current = e.clientX;
        }}
        onPointerUp={(e) => {
          if (pointerStartX.current === null) return;
          const delta = e.clientX - pointerStartX.current;
          pointerStartX.current = null;
          if (delta < -45) handleNext();
          else if (delta > 45) handlePrev();
        }}
      >
        <motion.div
          className="flex"
          animate={{ x: `-${clampedIndex * (100 / visibleCount)}%` }}
          transition={
            shouldReduceMotion
              ? { duration: 0.01 }
              : {
                  type: 'spring',
                  stiffness: 260,
                  damping: 29,
                  mass: 0.9,
                }
          }
        >
          {TESTIMONIALS.map((item) => (
            <div key={item.name} className="w-full md:w-1/3 shrink-0 px-2.5">
              <article className="h-full bg-white border border-[#E2E8F0] rounded-[24px] p-6 flex flex-col justify-between space-y-6 shadow-[0_14px_36px_-24px_rgba(15,23,42,0.18)]">
                <p className="text-sm text-[#0F172A] leading-relaxed">“{item.quote}”</p>
                <div className="pt-4 border-t border-[#F1F5F9] flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-[#0F172A] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                    {item.initials}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#0F172A] truncate">
                      {item.name}
                    </div>
                    <div className="text-[11px] text-[#64748B] truncate">
                      {item.role} · {item.organization}
                    </div>
                  </div>
                </div>
              </article>
            </div>
          ))}
        </motion.div>
      </div>

      <div
        className="mt-6 flex items-center justify-center gap-2"
        role="tablist"
        aria-label="Testimonial slides"
      >
        {Array.from({ length: maxIndex + 1 }).map((_, idx) => {
          const isActive = idx === clampedIndex;
          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-label={`Show testimonial group ${idx + 1}`}
              onClick={() => setActiveIndex(idx)}
              className={`h-1.5 rounded-full transition-[width,background-color] duration-200 cursor-pointer ${
                isActive ? 'w-7 bg-[#1D4ED8]' : 'w-2 bg-[#CBD5E1] hover:bg-[#94A3B8]'
              }`}
            />
          );
        })}
      </div>
    </section>
  );
};

const FAQ_ITEMS = [
  {
    q: 'When will the local PC desktop version be available?',
    a: 'The standalone desktop package that runs completely inside your own Windows, macOS, or Linux PC is currently Coming Soon. You can use the full Minutly web workspace today and subscribe to the product newsletter below to be notified as soon as desktop installers launch.',
  },
  {
    q: 'How will the desktop version keep confidential meeting data secure?',
    a: 'Our upcoming standalone desktop build is designed to run completely inside your own computer on Windows, macOS, or Linux, keeping your recordings, transcripts, and generated notes stored directly on your local drive.',
  },
  {
    q: 'Do I need to copy transcripts and paste them into another AI tool?',
    a: 'No. AI generation is integrated right inside your Minutly session. Select Minutes of Meeting, Topic Timeline, Lecture Summary, or Custom Notes and generate immediately alongside your editable transcript.',
  },
  {
    q: 'Can I capture live Google Meet, Zoom, or Microsoft Teams calls?',
    a: 'Yes. Capture browser tab/system audio or microphone input in real time, rename generic speaker labels globally in one click, and edit transcript wording inline while the session runs.',
  },
  {
    q: 'Which media files and export formats are supported?',
    a: 'Upload MP4, MKV, MOV, WEBM, MP3, WAV, or M4A recordings, or import TXT, SRT, VTT, and JSON transcripts directly. Export your finished artifacts as Markdown, TXT, JSON, or print-ready PDF.',
  },
];

export const FaqSection: React.FC = () => {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  const shouldReduceMotion = useReducedMotion();

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 py-12 sm:py-14 border-t border-[#E2E8F0]">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        <div className="lg:col-span-4 space-y-2">
          <div className="text-xs font-medium text-[#475569] flex items-center gap-2">
            <span className="font-mono text-[#1D4ED8]">04</span>
            <span aria-hidden="true">·</span>
            <span>Common Questions</span>
          </div>
          <h2 className="text-[clamp(1.75rem,3vw,2.35rem)] font-bold tracking-tight text-[#0F172A]">
            Answers before you start
          </h2>
          <p className="text-sm text-[#475569] leading-relaxed">
            Everything about local security, upcoming desktop builds, supported formats, and daily
            workflows.
          </p>
        </div>

        <div className="lg:col-span-8 space-y-3">
          {FAQ_ITEMS.map((item, idx) => {
            const isOpen = openIndex === idx;
            return (
              <div
                key={item.q}
                className="bg-white border border-[#E2E8F0] rounded-[20px] overflow-hidden"
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                  className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                >
                  <span className="text-sm font-semibold text-[#0F172A]">{item.q}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-[#64748B] shrink-0 transition-transform duration-200 ${
                      isOpen ? 'rotate-180 text-[#0F172A]' : ''
                    }`}
                  />
                </button>

                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      className="px-5 pb-4 pt-0.5 text-sm text-[#475569] leading-relaxed border-t border-[#F1F5F9]"
                    >
                      <div className="pt-3">{item.a}</div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
