import React, { useEffect, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { SystemCapabilities } from '../types/session';

interface SchemaBundle {
  sessionSchema: string;
  segmentSchema: string;
  artifactSchema: string;
}

interface SetupGuideViewProps {
  capabilities: SystemCapabilities | null;
}

const ARCHITECTURE_STAGES = [
  {
    step: '01',
    title: 'Audio & Transcript Ingestion',
    summary:
      'Capture live system/tab audio from Google Meet, Zoom, or Teams via getDisplayMedia or microphone via getUserMedia, upload recorded video/audio files (MP4, MKV, MOV, WEBM, MP3, WAV, M4A), or paste/import TXT, SRT, VTT, or JSON transcripts.',
  },
  {
    step: '02',
    title: 'Real-Time Streaming & Media Normalization',
    summary:
      'Live browser capture cycles MediaRecorder every 5 seconds into standalone EBML WebM clips streamed over Socket.io. Uploaded media arrives via multipart Express routes and is normalized by FFmpeg into 16kHz mono WAV audio.',
  },
  {
    step: '03',
    title: 'Speech-to-Text Engine & Cue Parsing',
    summary:
      'Normalized audio clips are sent to Groq Whisper Large free tier (/openai/v1/audio/transcriptions using GROQ_STT_MODEL, defaulting whisper-large-v3-turbo) with automatic Gemini fallback when GROQ_API_KEY is unset. Imported subtitle or text files bypass STT via structured cue and speaker parsing.',
  },
  {
    step: '04',
    title: 'Speaker Mapping & Real-Time Inline Editing',
    summary:
      'Transcript segments appear live with timestamps and speaker IDs (SPEAKER_00, SPEAKER_01). One-click speaker assignment updates every matching segment globally, and users can edit wording, add lines, or adjust timestamps inline.',
  },
  {
    step: '05',
    title: 'Grounded AI Intelligence Synthesis',
    summary:
      'With zero copy-pasting into external chat windows, the user selects Minutes of Meeting (MoM), Chronological Timeline, Video/Lecture Summary, or Custom Notes. Summarization routes to openai/gpt-oss-20b:free while complex extraction and deeper explanations run on openai/gpt-oss-120b.',
  },
  {
    step: '06',
    title: 'Dual Persistence & Multi-Format Export',
    summary:
      'Sessions, transcript segments, and edited artifacts auto-save to MongoDB via Mongoose ODM (with automatic local JSON store fallback when offline). Final notes export cleanly as Markdown, TXT, JSON, or print-ready PDF.',
  },
];

const ARCHITECTURE_DIAGRAM = `┌────────────────────────────────────────────────────────────────────┐
│                    React + Vite Studio Client                      │
│  getDisplayMedia / Mic ──▶ MediaRecorder ──▶ Socket.io Client      │
│  Media Upload (MP4/MKV/MP3/WAV) ──▶ REST /api/sessions/:id/upload  │
│  Manual Transcript / Inline Editor ──▶ Auto-Save & PDF/MD Export   │
└───────────────────────────┬───────────────────────────┬────────────┘
                            │ Socket.io (:3000)         │ REST /api/*
                            ▼                           ▼
┌────────────────────────────────────────────────────────────────────┐
│              Node.js + Express + Socket.io Server (:3000)          │
│  ┌──────────────────────┐  ┌────────────────────────────────────┐  │
│  │ FFmpeg Audio Pipe    │  │ Groq STT & Tiered GPT-OSS AI       │  │
│  │ - 16kHz Mono WAV     │  │ - STT: Groq whisper-large-v3-turbo │  │
│  │ - SRT/VTT/TXT Parser │  │ - Summary: openai/gpt-oss-20b:free │  │
│  │                      │  │ - Complex: openai/gpt-oss-120b     │  │
│  └──────────────────────┘  └────────────────────────────────────┘  │
└───────────────────────────────────────┬────────────────────────────┘
                                        │ Mongoose ODM
                                        ▼
                       ┌────────────────────────────────┐
                       │ MongoDB (Session, Segment,     │
                       │ GeneratedArtifact) or Local    │
                       │ JSON Store Fallback            │
                       └────────────────────────────────┘`;

export const SetupGuideView: React.FC<SetupGuideViewProps> = ({ capabilities }) => {
  const [schemas, setSchemas] = useState<SchemaBundle | null>(null);
  const [activeTab, setActiveTab] = useState<'session' | 'segment' | 'artifact'>('session');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/schemas')
      .then((r) => r.json())
      .then((data) => setSchemas(data))
      .catch(() => {});
  }, []);

  const activeCode =
    activeTab === 'session'
      ? schemas?.sessionSchema || ''
      : activeTab === 'segment'
        ? schemas?.segmentSchema || ''
        : schemas?.artifactSchema || '';

  const handleCopy = async () => {
    if (!activeCode) return;
    await navigator.clipboard.writeText(activeCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownloadPdf = () => {
    window.print();
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-10 space-y-7 print-full">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="text-xs font-medium text-[#475569] flex items-center gap-2 no-print">
            <span className="font-mono text-[#1D4ED8]">01</span>
            <span aria-hidden="true">·</span>
            <span>Architecture & Local Setup</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A]">
            End-to-End Architecture & Setup
          </h1>
          <p className="text-sm text-[#475569] leading-relaxed">
            Complete technical walkthrough of Minutly from live audio capture and FFmpeg
            normalization through Groq Whisper Large transcription, speaker mapping, GPT-OSS
            synthesis, and MongoDB persistence.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadPdf}
          className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] shadow-sm transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 no-print cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Download PDF
        </button>
      </div>

      {/* Beginning-to-End 6-Stage Pipeline */}
      <section className="bg-white border border-[#E2E8F0] rounded-[24px] p-6 space-y-4 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-[#0F172A]">
            Beginning-to-End Software Pipeline
          </h2>
          <p className="text-xs text-[#475569]">
            Every step from raw audio or transcript input to editable, exportable intelligence.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {ARCHITECTURE_STAGES.map((stage) => (
            <div
              key={stage.step}
              className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-1.5"
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono font-semibold text-[#1D4ED8]">
                  {stage.step}
                </span>
                <h3 className="text-xs font-semibold text-[#0F172A]">{stage.title}</h3>
              </div>
              <p className="text-xs text-[#475569] leading-relaxed">{stage.summary}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-white border border-[#E2E8F0] rounded-[24px] p-6 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
        <h2 className="text-sm font-semibold text-[#0F172A] mb-3.5">Runtime Configuration</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-1">
            <div className="text-[#475569]">Groq Whisper STT</div>
            <div className="font-semibold font-mono text-[#0F172A] truncate">
              {capabilities?.sttModel || 'whisper-large-v3-turbo'}
            </div>
            <div className="text-[11px] text-[#64748B]">
              {capabilities?.groqConfigured ? 'GROQ_API_KEY ready' : 'GROQ_API_KEY not set'}
            </div>
          </div>
          <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-1">
            <div className="text-[#475569]">Summarization Model</div>
            <div className="font-semibold font-mono text-[#0F172A] truncate">
              {capabilities?.summaryModel || 'openai/gpt-oss-20b:free'}
            </div>
            <div className="text-[11px] text-[#64748B]">
              {capabilities?.openrouterConfigured
                ? 'OpenRouter ready'
                : 'OPENROUTER_API_KEY not set'}
            </div>
          </div>
          <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-1">
            <div className="text-[#475569]">Complex Tasks Model</div>
            <div className="font-semibold font-mono text-[#0F172A] truncate">
              {capabilities?.complexModel || 'openai/gpt-oss-120b'}
            </div>
            <div className="text-[11px] text-[#64748B]">MoM · Timeline · Custom · Explain</div>
          </div>
          <div className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-1">
            <div className="text-[#475569]">Database & Media</div>
            <div className="font-semibold text-[#0F172A]">
              {capabilities?.mongoConnected ? 'MongoDB' : 'Local JSON Store'} ·{' '}
              {capabilities?.ffmpegAvailable ? 'FFmpeg Ready' : 'No FFmpeg'}
            </div>
          </div>
        </div>
      </section>

      <section className="bg-white border border-[#E2E8F0] rounded-[24px] p-6 space-y-3 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
        <h2 className="text-sm font-semibold text-[#0F172A]">System Architecture Diagram</h2>
        <pre className="text-xs font-mono leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl p-4 overflow-x-auto text-[#0F172A]">
          {ARCHITECTURE_DIAGRAM}
        </pre>
      </section>

      <section className="bg-white border border-[#E2E8F0] rounded-[24px] p-6 space-y-3 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
        <h2 className="text-sm font-semibold text-[#0F172A]">Local Environment Setup</h2>
        <pre className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl p-4 text-xs font-mono overflow-x-auto text-[#0F172A]">
{`cp .env.example .env
# Set GROQ_API_KEY, OPENROUTER_API_KEY, and MONGODB_URI in .env
npm install
npm run dev`}
        </pre>
      </section>

      <section className="bg-white border border-[#E2E8F0] rounded-[24px] overflow-hidden shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
        <div className="px-6 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-white border border-[#E2E8F0] rounded-full no-print">
            {[
              { id: 'session' as const, label: 'Session Schema' },
              { id: 'segment' as const, label: 'TranscriptSegment Schema' },
              { id: 'artifact' as const, label: 'GeneratedArtifact Schema' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  activeTab === t.id
                    ? 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <span className="hidden print:inline text-xs font-semibold text-[#0F172A]">
            Mongoose Schema ({activeTab})
          </span>

          <button
            type="button"
            onClick={handleCopy}
            className="px-3.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] rounded-full text-[#0F172A] hover:bg-[#F1F5F9] inline-flex items-center gap-1.5 no-print cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#16A34A]" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy Schema
              </>
            )}
          </button>
        </div>

        <pre className="p-6 text-xs font-mono leading-relaxed overflow-x-auto max-h-[420px] print:max-h-none print:overflow-visible bg-white text-[#0F172A]">
          {activeCode || 'Loading schemas...'}
        </pre>
      </section>
    </div>
  );
};
