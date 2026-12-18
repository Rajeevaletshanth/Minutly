import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  // Activity,
  // Check,
  // ChevronDown,
  // ChevronUp,
  // Copy,
  ExternalLink,
  FileAudio,
  FileText,
  Mic,
  Monitor,
  Plus,
  // RefreshCw,
  Square,
  Upload,
  X,
} from 'lucide-react';
import type { InputSourceType, SessionDTO } from '../types/session';
import { formatSeconds } from '../utils/exportSession';

/*
// Disabled: Hugging Face ZeroGPU Gradio deployment snippets (Groq Whisper Large v3 Turbo is always used)
const HF_REQUIREMENTS_TXT = `torch
transformers>=5.0.0
accelerate`;

const HF_APP_PY = `import spaces
import torch
import gradio as gr
from transformers import pipeline

MODEL_MAP = {
    "turbo": "openai/whisper-large-v3-turbo",
    "small": "openai/whisper-small",
    "base": "openai/whisper-base",
}

_pipes = {
    "turbo": pipeline(
        "automatic-speech-recognition",
        model=MODEL_MAP["turbo"],
        dtype=torch.float16,
        device="cuda:0" if torch.cuda.is_available() else "cpu",
    )
}


def _get_pipe(model_size: str):
    clean = (model_size or "turbo").strip().lower()
    if clean not in MODEL_MAP:
        clean = "turbo"
    if clean not in _pipes:
        _pipes[clean] = pipeline(
            "automatic-speech-recognition",
            model=MODEL_MAP[clean],
            dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
            device="cuda:0" if torch.cuda.is_available() else "cpu",
        )
    return _pipes[clean], clean


@spaces.GPU(duration=60)
def transcribe(audio_file, model_size: str = "turbo", prompt: str = ""):
    if isinstance(audio_file, dict):
        audio_file = audio_file.get("path") or audio_file.get("url")
    if not audio_file:
        return {"text": "", "segments": [], "model": model_size}

    pipe, clean_size = _get_pipe(model_size)
    out = pipe(
        audio_file,
        chunk_length_s=30,
        batch_size=16,
        generate_kwargs={"task": "transcribe"},
        return_timestamps=True,
    )

    segments = []
    for chunk in out.get("chunks") or []:
        text = (chunk.get("text") or "").strip()
        if not text:
            continue
        ts = chunk.get("timestamp") or (0.0, 0.0)
        start = float(ts[0]) if ts[0] is not None else 0.0
        end = float(ts[1]) if len(ts) > 1 and ts[1] is not None else start + 2.0
        segments.append(
            {
                "start": round(start, 2),
                "end": round(end, 2),
                "text": text,
            }
        )

    full_text = (out.get("text") or "").strip()
    if not segments and full_text:
        segments = [{"start": 0.0, "end": 2.0, "text": full_text}]

    return {
        "text": full_text,
        "segments": segments,
        "model": clean_size,
        "language": None,
    }


with gr.Blocks(title="Minutly Live STT") as demo:
    gr.Markdown("## Minutly Live STT (Gradio 6 + ZeroGPU Whisper)")
    with gr.Row():
        audio_in = gr.Audio(type="filepath", label="Audio Clip")
        model_in = gr.Dropdown(["turbo", "small", "base"], value="turbo", label="Model Size")
        prompt_in = gr.Textbox(value="", label="Context Prompt (Optional)")
    run_btn = gr.Button("Transcribe", variant="primary")
    json_out = gr.JSON(label="Transcript JSON")

    run_btn.click(
        fn=transcribe,
        inputs=[audio_in, model_in, prompt_in],
        outputs=json_out,
        api_name="transcribe",
    )

if __name__ == "__main__":
    demo.queue().launch(show_error=True)`;
*/

interface CapturePanelProps {
  session: SessionDTO;
  isCapturing: boolean;
  onStartLiveCapture: (mode: 'tab' | 'mic') => Promise<void>;
  onStopLiveCapture: () => void;
  audioLevel: number;
  captureElapsedSec: number;
  captureMode: 'tab' | 'mic' | null;
  displayCaptureBlocked?: boolean;
  // Disabled HF / STT selector props:
  // sttEngine: SttEngineId;
  // hfSpaceUrl: string;
  // defaultHfSpaceUrl: string;
  // hfTokenConfigured?: boolean;
  // onChangeSttEngine: (engine: SttEngineId) => void;
  // onChangeHfSpaceUrl: (url: string) => void;
  onUploadMedia: (file: File) => Promise<void>;
  onCancelUpload: () => void;
  isUploading: boolean;
  uploadProgress: number;
  uploadStage: 'uploading' | 'transcribing' | null;
  uploadingFileName: string | null;
  onSubmitManualTranscript: (text: string, formatHint?: string) => Promise<void>;
  isParsingManual: boolean;
  onUpdateParticipants: (participants: string[]) => Promise<void>;
  onUpdateSourceTab: (tab: InputSourceType) => void;
}

export const CapturePanel: React.FC<CapturePanelProps> = ({
  session,
  isCapturing,
  onStartLiveCapture,
  onStopLiveCapture,
  audioLevel,
  captureElapsedSec,
  captureMode,
  displayCaptureBlocked = false,
  onUploadMedia,
  onCancelUpload,
  isUploading,
  uploadProgress,
  uploadStage,
  uploadingFileName,
  onSubmitManualTranscript,
  isParsingManual,
  onUpdateParticipants,
  onUpdateSourceTab,
}) => {
  const [activeTab, setActiveTab] = useState<InputSourceType>(session.sourceType || 'live');
  const [manualText, setManualText] = useState('');
  const [manualFormat, setManualFormat] = useState<string>('auto');
  const [newParticipant, setNewParticipant] = useState('');
  const [dragOver, setDragOver] = useState(false);
  // Disabled Hugging Face Space UI state:
  // const [spaceUrlDraft, setSpaceUrlDraft] = useState('');
  // const [checkingSpace, setCheckingSpace] = useState(false);
  // const [spaceHealth, setSpaceHealth] = useState<{ ok: boolean; status: number; message: string } | null>(null);
  // const [showHfSetupGuide, setShowHfSetupGuide] = useState(false);
  // const [copiedSnippet, setCopiedSnippet] = useState<string | null>(null);
  const shouldReduceMotion = useReducedMotion();

  const mediaFileInputRef = useRef<HTMLInputElement>(null);
  const transcriptFileInputRef = useRef<HTMLInputElement>(null);

  /*
  // Disabled Hugging Face Space health & copy helpers
  const handleCheckHfSpace = async () => { ... };
  const handleCopySnippet = async (key: string, text: string) => { ... };
  */

  useEffect(() => {
    setActiveTab(session.sourceType || 'live');
  }, [session.id, session.sourceType]);

  const handleTabChange = (tab: InputSourceType) => {
    setActiveTab(tab);
    onUpdateSourceTab(tab);
  };

  const handleAddParticipant = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newParticipant.trim();
    if (!clean) return;
    if (!session.participants.includes(clean)) {
      await onUpdateParticipants([...session.participants, clean]);
    }
    setNewParticipant('');
  };

  const handleRemoveParticipant = async (name: string) => {
    await onUpdateParticipants(session.participants.filter((p) => p !== name));
  };

  const handleTranscriptFileRead = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    const content = await file.text();
    setManualText(content);
    if (ext && ['txt', 'srt', 'vtt', 'json'].includes(ext)) {
      setManualFormat(ext);
    }
  };

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-[24px] p-5 sm:p-6 space-y-4 shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Audio & Transcript Source</h2>
          <p className="text-xs text-[#475569]">
            Capture a live call, upload video or audio, or import an existing transcript
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Input source mode"
          className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 bg-[#F8FAFC] rounded-full border border-[#E2E8F0] w-full sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'live'}
            onClick={() => handleTabChange('live')}
            className={`px-2.5 sm:px-3.5 py-2 sm:py-1.5 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'live'
                ? 'bg-[#0F172A] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Monitor className="w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Live</span>
            <span className="hidden sm:inline">Live Call</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'upload'}
            onClick={() => handleTabChange('upload')}
            className={`px-2.5 sm:px-3.5 py-2 sm:py-1.5 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'upload'
                ? 'bg-[#0F172A] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <FileAudio className="w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Media</span>
            <span className="hidden sm:inline">Media File</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manual'}
            onClick={() => handleTabChange('manual')}
            className={`px-2.5 sm:px-3.5 py-2 sm:py-1.5 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'manual'
                ? 'bg-[#0F172A] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Text</span>
            <span className="hidden sm:inline">Transcript</span>
          </button>
        </div>
      </div>

      {/*
      // Disabled: Voice / STT Model selector & Hugging Face Space setup (always uses Groq whisper-large-v3-turbo)
      {(activeTab === 'live' || activeTab === 'upload') && (
        <div className="border border-[#E2E8F0] rounded-2xl px-4 py-3 bg-[#F8FAFC] space-y-2.5">
          ...
        </div>
      )}
      */}

      {/* Live Audio Capture Mode */}
      {activeTab === 'live' && (
        <div className="border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 bg-[#F8FAFC] space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#0F172A]">
                {isCapturing ? (
                  <>
                    <span className="inline-block w-2 h-2 rounded-full bg-[#DC2626] animate-pulse" />
                    <span>
                      Recording {captureMode === 'tab' ? 'System / Tab Audio' : 'Microphone'}
                    </span>
                    <span className="text-[#475569]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-[#0F172A]">
                      {formatSeconds(captureElapsedSec)}
                    </span>
                  </>
                ) : (
                  <span>Ready to stream audio chunks in real time</span>
                )}
              </div>
              <p className="text-xs text-[#475569]">
                For Google Meet, Zoom, or Teams in a browser tab, choose Capture Tab / System Audio
                and enable Share Audio in the browser prompt.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
              {!isCapturing ? (
                <>
                  {!displayCaptureBlocked ? (
                    <button
                      type="button"
                      onClick={() => onStartLiveCapture('tab')}
                      className="w-full sm:w-auto justify-center px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Monitor className="w-3.5 h-3.5" />
                      Capture Tab / System Audio
                    </button>
                  ) : (
                    <a
                      href={typeof window !== 'undefined' ? window.location.href : '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full sm:w-auto justify-center px-4 py-2 text-xs font-medium bg-white text-[#0F172A] border border-[#E2E8F0] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Full Tab for System Audio
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => onStartLiveCapture('mic')}
                    className={`w-full sm:w-auto justify-center px-4 py-2 text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer ${
                      displayCaptureBlocked
                        ? 'bg-[#0F172A] text-white hover:bg-[#1E293B]'
                        : 'bg-white text-[#0F172A] border border-[#E2E8F0] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    <Mic className="w-3.5 h-3.5" />
                    Capture Microphone
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onStopLiveCapture}
                  className="w-full sm:w-auto justify-center px-5 py-2 text-xs font-medium bg-[#DC2626] text-white rounded-full hover:bg-[#B91C1C] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  Stop Capture
                </button>
              )}
            </div>
          </div>

          {displayCaptureBlocked && !isCapturing && (
            <div className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-xl px-3.5 py-2.5">
              System/tab screen-audio capture is restricted inside embedded preview frames by the
              browser Permissions Policy. Use <strong>Capture Microphone</strong> here, or click{' '}
              <strong>Open Full Tab for System Audio</strong> to capture Google Meet, Zoom, or Teams
              tab audio directly.
            </div>
          )}

          {/* Live Signal Meter */}
          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono tabular-nums text-[#475569] w-16 shrink-0">
              Input Level
            </span>
            <div className="flex-1 h-2 bg-[#E2E8F0] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#1D4ED8] transition-[width] duration-100 rounded-full"
                style={{ width: `${Math.min(100, Math.round(audioLevel * 100))}%` }}
              />
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[#475569] w-10 text-right">
              {Math.round(audioLevel * 100)}%
            </span>
          </div>
        </div>
      )}

      {/* Upload Audio / Video Mode with Real Progress Bar */}
      {activeTab === 'upload' && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const file = e.dataTransfer.files?.[0];
            if (file && !isUploading) onUploadMedia(file);
          }}
          className={`border border-dashed rounded-2xl p-6 text-center transition-colors ${
            dragOver
              ? 'border-[#1D4ED8] bg-[#1D4ED8]/5'
              : 'border-[#CBD5E1] bg-[#F8FAFC]'
          }`}
        >
          <input
            ref={mediaFileInputRef}
            type="file"
            accept=".mp4,.mkv,.mov,.webm,.mp3,.wav,.m4a,audio/*,video/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadMedia(file);
              e.target.value = '';
            }}
          />

          {isUploading ? (
            <div className="max-w-lg mx-auto py-2 space-y-3 text-left">
              <div className="flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-[#0F172A] truncate">
                    {uploadingFileName || 'Uploading media file'}
                  </div>
                  <div className="text-[#475569]">
                    {uploadStage === 'transcribing'
                      ? 'Extracting 16kHz audio via FFmpeg & transcribing speech...'
                      : 'Uploading recording to Minutly server...'}
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-mono font-semibold text-[#0F172A] tabular-nums">
                    {uploadStage === 'transcribing' ? 'Transcribing' : `${uploadProgress}%`}
                  </span>
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="px-3 py-1.5 text-xs font-medium bg-white border border-[#FECACA] text-[#DC2626] rounded-full hover:bg-[#FEF2F2] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancel
                  </button>
                </div>
              </div>

              {/* Real Progress Track */}
              <div className="h-2 w-full bg-[#E2E8F0] rounded-full overflow-hidden relative">
                {uploadStage === 'transcribing' ? (
                  <>
                    <div className="absolute inset-0 bg-[#1D4ED8]/20" />
                    <motion.div
                      animate={shouldReduceMotion ? { x: '0%' } : { x: ['-40%', '140%'] }}
                      transition={
                        shouldReduceMotion
                          ? undefined
                          : { repeat: Infinity, duration: 1.25, ease: 'easeInOut' }
                      }
                      className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#0F172A] via-[#1D4ED8] to-[#0F172A]"
                    />
                  </>
                ) : (
                  <motion.div
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: Math.max(0.03, uploadProgress / 100) }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    style={{ originX: 0 }}
                    className="h-full w-full rounded-full bg-[#0F172A]"
                  />
                )}
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                <span>Step 1 · File Upload</span>
                <span className={uploadStage === 'transcribing' ? 'text-[#1D4ED8] font-medium' : ''}>
                  Step 2 · Audio Normalization & STT
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2.5">
              <div className="w-10 h-10 rounded-full bg-white border border-[#E2E8F0] flex items-center justify-center">
                <Upload className="w-4 h-4 text-[#0F172A]" />
              </div>
              <div className="text-xs font-semibold text-[#0F172A]">
                Drop a recording here or browse from disk
              </div>
              <div className="text-xs text-[#475569]">
                Supports MP4, MKV, MOV, WEBM, MP3, WAV, M4A · Processed via FFmpeg + AI STT
              </div>
              <button
                type="button"
                onClick={() => mediaFileInputRef.current?.click()}
                className="mt-1 px-5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Choose Audio / Video File
              </button>
            </div>
          )}
        </div>
      )}

      {/* Manual Transcript Import Mode */}
      {activeTab === 'manual' && (
        <div className="border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 bg-[#F8FAFC] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label htmlFor="manual-format" className="text-xs font-medium text-[#475569]">
                Format
              </label>
              <select
                id="manual-format"
                value={manualFormat}
                onChange={(e) => setManualFormat(e.target.value)}
                className="text-xs bg-white border border-[#E2E8F0] rounded-full px-3 py-1.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
              >
                <option value="auto">Auto-detect (.txt, .srt, .vtt, .json)</option>
                <option value="txt">Plain Text ([00:12] Speaker: ...)</option>
                <option value="srt">SubRip (.srt)</option>
                <option value="vtt">WebVTT (.vtt)</option>
                <option value="json">Structured JSON</option>
              </select>
            </div>

            <div>
              <input
                ref={transcriptFileInputRef}
                type="file"
                accept=".txt,.srt,.vtt,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleTranscriptFileRead(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => transcriptFileInputRef.current?.click()}
                className="px-3.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Load .txt / .srt / .vtt / .json
              </button>
            </div>
          </div>

          <textarea
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            rows={4}
            placeholder={`Paste transcript here. Example:\n[00:05] Alex: Let's finalize the database schema.\n[00:18] Jordan: Agreed, I will publish the migration by Thursday.`}
            className="w-full text-xs font-mono bg-white border border-[#E2E8F0] rounded-xl p-3.5 text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
          />

          <div className="flex justify-end">
            <button
              type="button"
              disabled={!manualText.trim() || isParsingManual}
              onClick={() =>
                onSubmitManualTranscript(
                  manualText,
                  manualFormat === 'auto' ? undefined : manualFormat
                )
              }
              className="px-5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isParsingManual ? 'Importing Transcript...' : 'Import Transcript Segments'}
            </button>
          </div>
        </div>
      )}

      {/* Optional Participant Pre-Tagging Row */}
      <div className="pt-2 border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#475569]">
          <span className="font-medium text-[#0F172A]">Participants:</span>
          {session.participants.length === 0 ? (
            <span>None listed yet (add names for 1-click speaker assignment)</span>
          ) : (
            session.participants.map((name, index) => (
              <span key={name} className="inline-flex items-center gap-1 text-[#0F172A]">
                {index > 0 && (
                  <span className="text-[#94A3B8] mr-1" aria-hidden="true">
                    ·
                  </span>
                )}
                <span>{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={() => handleRemoveParticipant(name)}
                  className="text-[#94A3B8] hover:text-[#DC2626] transition-colors cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))
          )}
        </div>

        <form onSubmit={handleAddParticipant} className="flex items-center gap-1.5 w-full sm:w-auto">
          <input
            type="text"
            value={newParticipant}
            onChange={(e) => setNewParticipant(e.target.value)}
            placeholder="Add participant name"
            className="text-xs bg-white border border-[#E2E8F0] rounded-full px-3.5 py-1.5 text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 flex-1 sm:w-44 min-w-0"
          />
          <button
            type="submit"
            className="px-3.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </form>
      </div>
    </section>
  );
};
