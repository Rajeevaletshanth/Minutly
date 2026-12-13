import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Check,
  Clock,
  Download,
  FileCheck2,
  FileText,
  Plus,
  Printer,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Video,
} from 'lucide-react';
import type {
  ActionItem,
  ArtifactType,
  CustomArtifactContent,
  GeneratedArtifactDTO,
  MomArtifactContent,
  SelectedOutputs,
  SessionDTO,
  SystemCapabilities,
  TimelineEntry,
  TranscriptSegmentDTO,
  VideoChapter,
  VideoSummaryContent,
} from '../types/session';
import {
  buildMarkdownExport,
  buildPlainTextExport,
  downloadTextFile,
  formatSeconds,
} from '../utils/exportSession';

interface ArtifactStudioProps {
  session: SessionDTO;
  segments: TranscriptSegmentDTO[];
  artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>;
  capabilities: SystemCapabilities | null;
  isGenerating: boolean;
  onUpdateOutputsConfig: (patch: {
    selectedOutputs?: SelectedOutputs;
    customPreset?: string;
    customPrompt?: string;
  }) => Promise<void>;
  onGenerate: (
    outputs: SelectedOutputs,
    customPreset: string,
    customPrompt: string
  ) => Promise<void>;
  onSaveArtifact: (
    type: ArtifactType,
    content: GeneratedArtifactDTO['content']
  ) => Promise<void>;
  onJumpToTimestamp: (seconds: number) => void;
}

const CUSTOM_PRESETS = [
  {
    id: 'executive-brief',
    label: 'Executive Brief',
    prompt:
      'Produce a concise 1-page executive brief covering strategic context, risks, blockers, and next steps.',
  },
  {
    id: 'engineering-decisions',
    label: 'Engineering ADR Notes',
    prompt:
      'Summarize technical architecture trade-offs, system constraints, and engineering decisions made.',
  },
  {
    id: 'lecture-study-guide',
    label: 'Lecture Study Guide',
    prompt:
      'Create a structured study guide with core concepts, definitions, and review questions from this recording.',
  },
  {
    id: 'custom-freeform',
    label: 'Freeform Custom Prompt',
    prompt: '',
  },
];

const ARTIFACT_TABS: {
  id: ArtifactType;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'mom', label: 'Minutes of Meeting', shortLabel: 'MoM', Icon: FileCheck2 },
  { id: 'timeline', label: 'Timeline', shortLabel: 'Timeline', Icon: Clock },
  { id: 'videoSummary', label: 'Video Summary', shortLabel: 'Summary', Icon: Video },
  { id: 'custom', label: 'Custom Notes', shortLabel: 'Custom', Icon: SlidersHorizontal },
];

export const ArtifactStudio: React.FC<ArtifactStudioProps> = ({
  session,
  segments,
  artifacts,
  capabilities,
  isGenerating,
  onUpdateOutputsConfig,
  onGenerate,
  onSaveArtifact,
  onJumpToTimestamp,
}) => {
  const [selectedOutputs, setSelectedOutputs] = useState<SelectedOutputs>(
    session.selectedOutputs
  );
  const [customPreset, setCustomPreset] = useState(
    session.customPreset || 'executive-brief'
  );
  const [customPrompt, setCustomPrompt] = useState(session.customPrompt || '');
  const [activeTab, setActiveTab] = useState<ArtifactType>('mom');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Local editable drafts synced from artifacts
  const [momDraft, setMomDraft] = useState<MomArtifactContent | null>(null);
  const [timelineDraft, setTimelineDraft] = useState<TimelineEntry[] | null>(null);
  const [videoDraft, setVideoDraft] = useState<VideoSummaryContent | null>(null);
  const [customDraft, setCustomDraft] = useState<CustomArtifactContent | null>(null);

  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedOutputs(session.selectedOutputs);
    setCustomPreset(session.customPreset || 'executive-brief');
    setCustomPrompt(session.customPrompt || '');
  }, [session.id, session.selectedOutputs, session.customPreset, session.customPrompt]);

  useEffect(() => {
    setMomDraft((artifacts.mom?.content as MomArtifactContent) || null);
    setTimelineDraft(
      (artifacts.timeline?.content as { entries: TimelineEntry[] } | undefined)?.entries ||
        null
    );
    setVideoDraft((artifacts.videoSummary?.content as VideoSummaryContent) || null);
    setCustomDraft((artifacts.custom?.content as CustomArtifactContent) || null);

    // Pick first available tab if current tab has no data
    if (!artifacts[activeTab]) {
      const firstAvailable = ARTIFACT_TABS.find((t) => Boolean(artifacts[t.id]));
      if (firstAvailable) setActiveTab(firstAvailable.id);
    }
  }, [session.id, artifacts]);

  const scheduleAutoSave = (
    type: ArtifactType,
    content: GeneratedArtifactDTO['content']
  ) => {
    setSaveState('saving');
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(async () => {
      await onSaveArtifact(type, content);
      setSaveState('saved');
      window.setTimeout(() => setSaveState('idle'), 1800);
    }, 650);
  };

  const toggleOutput = async (key: keyof SelectedOutputs) => {
    const next = { ...selectedOutputs, [key]: !selectedOutputs[key] };
    setSelectedOutputs(next);
    await onUpdateOutputsConfig({ selectedOutputs: next });
  };

  const handlePresetChange = async (presetId: string) => {
    const found = CUSTOM_PRESETS.find((p) => p.id === presetId);
    const nextPrompt = found && found.prompt ? found.prompt : customPrompt;
    setCustomPreset(presetId);
    setCustomPrompt(nextPrompt);
    await onUpdateOutputsConfig({ customPreset: presetId, customPrompt: nextPrompt });
  };

  const handleExport = (format: 'md' | 'json' | 'txt') => {
    const slug = session.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'session';
    if (format === 'md') {
      downloadTextFile(
        `${slug}.md`,
        buildMarkdownExport(session, segments, artifacts),
        'text/markdown'
      );
    } else if (format === 'txt') {
      downloadTextFile(
        `${slug}.txt`,
        buildPlainTextExport(session, segments, artifacts),
        'text/plain'
      );
    } else {
      downloadTextFile(
        `${slug}.json`,
        JSON.stringify({ session, segments, artifacts }, null, 2),
        'application/json'
      );
    }
  };

  const anySelected =
    selectedOutputs.mom ||
    selectedOutputs.timeline ||
    selectedOutputs.videoSummary ||
    selectedOutputs.custom;

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-[24px] flex flex-col min-h-[520px] shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)] overflow-hidden print-full">
      {/* Configuration & Generation Bar */}
      <div className="p-5 sm:p-6 border-b border-[#E2E8F0] space-y-4 no-print">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">
              Output Selection & AI Synthesis
            </h2>
            <p className="text-xs text-[#475569]">
              Choose which deliverables to generate; every section remains editable inline
            </p>
          </div>

          <div className="text-xs text-[#475569] font-mono">
            {capabilities?.llmModel || 'openrouter/free'}
          </div>
        </div>

        {/* Explicit Output Checkboxes */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[
            { key: 'mom' as const, label: 'Minutes of Meeting' },
            { key: 'timeline' as const, label: 'Topic Timeline' },
            { key: 'videoSummary' as const, label: 'Video Summary' },
            { key: 'custom' as const, label: 'Custom Notes' },
          ].map((opt) => (
            <label
              key={opt.key}
              className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-medium cursor-pointer transition-colors ${
                selectedOutputs[opt.key]
                  ? 'border-[#0F172A] bg-[#0F172A]/5 text-[#0F172A]'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              <input
                type="checkbox"
                checked={selectedOutputs[opt.key]}
                onChange={() => toggleOutput(opt.key)}
                className="accent-[#0F172A] rounded"
              />
              <span className="truncate">{opt.label}</span>
            </label>
          ))}
        </div>

        {/* Custom Notes Preset & Prompt */}
        {selectedOutputs.custom && (
          <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#0F172A]">Custom Output Preset</span>
              <select
                value={customPreset}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="text-xs bg-white border border-[#E2E8F0] rounded-full px-3 py-1 text-[#0F172A]"
              >
                {CUSTOM_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              onBlur={() => onUpdateOutputsConfig({ customPrompt })}
              rows={2}
              placeholder="Enter custom instructions for the AI synthesis..."
              className="w-full text-xs bg-white border border-[#E2E8F0] rounded-xl p-2.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#475569]">
            {saveState === 'saving' && 'Saving edits...'}
            {saveState === 'saved' && (
              <span className="text-[#16A34A] inline-flex items-center gap-1 font-medium">
                <Check className="w-3.5 h-3.5" />
                Saved to session
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={isGenerating || segments.length === 0 || !anySelected}
            onClick={() =>
              onGenerate(selectedOutputs, customPreset, customPrompt)
            }
            className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isGenerating ? 'Synthesizing Artifacts...' : 'Generate Selected Outputs'}
          </button>
        </div>
      </div>

      {/* Artifact Tabs & Export Bar */}
      <div className="px-4 sm:px-5 py-3 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2.5 bg-[#F8FAFC] no-print">
        <div className="grid grid-cols-4 sm:inline-flex items-center gap-1 p-1 bg-white border border-[#E2E8F0] rounded-full w-full sm:w-auto">
          {ARTIFACT_TABS.map((tab) => {
            const hasContent = Boolean(artifacts[tab.id]);
            const TabIcon = tab.Icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1 cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-[#0F172A] text-white'
                    : hasContent
                      ? 'text-[#0F172A] hover:bg-[#F1F5F9]'
                      : 'text-[#94A3B8] hover:text-[#475569]'
                }`}
              >
                <TabIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">{tab.shortLabel}</span>
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-end">
          <button
            type="button"
            onClick={() => handleExport('md')}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            MD
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer"
          >
            JSON
          </button>
          <button
            type="button"
            onClick={() => handleExport('txt')}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer"
          >
            TXT
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            PDF
          </button>
        </div>
      </div>

      {/* Editable Artifact Body */}
      <div className="p-5 sm:p-6 flex-1 overflow-y-auto space-y-6">
        {isGenerating ? (
          <SynthesisLoadingState selectedOutputs={selectedOutputs} />
        ) : (
          <>
            {/* Minutes of Meeting Editor */}
            {activeTab === 'mom' && (
              <>
                {!momDraft ? (
                  <EmptyArtifactNotice
                    title="No Minutes of Meeting generated yet"
                    hint="Check Minutes of Meeting above and click Generate Selected Outputs, or create an empty editable draft."
                    onCreateBlank={() => {
                      const blank: MomArtifactContent = {
                        executiveSummary: '',
                        keyDiscussionPoints: [''],
                        decisionsMade: [''],
                        actionItems: [
                          {
                            id: crypto.randomUUID(),
                            owner: 'Unassigned',
                            task: '',
                            deadline: 'TBD',
                            status: 'open',
                          },
                        ],
                        openQuestions: [''],
                      };
                      setMomDraft(blank);
                      scheduleAutoSave('mom', blank);
                    }}
                  />
                ) : (
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#475569]">
                        Executive Summary
                      </label>
                      <textarea
                        value={momDraft.executiveSummary}
                        onChange={(e) => {
                          const next = { ...momDraft, executiveSummary: e.target.value };
                          setMomDraft(next);
                          scheduleAutoSave('mom', next);
                        }}
                        rows={3}
                        className="w-full text-sm leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3 text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                      />
                    </div>

                    <EditableStringList
                      label="Key Discussion Points"
                      items={momDraft.keyDiscussionPoints}
                      onChange={(items) => {
                        const next = { ...momDraft, keyDiscussionPoints: items };
                        setMomDraft(next);
                        scheduleAutoSave('mom', next);
                      }}
                    />

                    <EditableStringList
                      label="Decisions Made"
                      items={momDraft.decisionsMade}
                      onChange={(items) => {
                        const next = { ...momDraft, decisionsMade: items };
                        setMomDraft(next);
                        scheduleAutoSave('mom', next);
                      }}
                    />

                    {/* Action Items Table */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#475569]">
                          Action Items
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const nextItems: ActionItem[] = [
                              ...momDraft.actionItems,
                              {
                                id: crypto.randomUUID(),
                                owner: 'Unassigned',
                                task: '',
                                deadline: 'TBD',
                                status: 'open',
                              },
                            ];
                            const next = { ...momDraft, actionItems: nextItems };
                            setMomDraft(next);
                            scheduleAutoSave('mom', next);
                          }}
                          className="text-xs font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Action Item
                        </button>
                      </div>

                      <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                        <table className="w-full min-w-[480px] text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                              <th className="py-2.5 px-3 font-medium w-32">Owner</th>
                              <th className="py-2.5 px-3 font-medium">Task</th>
                              <th className="py-2.5 px-3 font-medium w-28">Deadline</th>
                              <th className="py-2.5 px-3 font-medium w-20 text-right">State</th>
                              <th className="py-2.5 px-2 w-8" />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#F1F5F9]">
                            {momDraft.actionItems.map((item, idx) => (
                              <tr key={item.id || idx} className="hover:bg-[#F8FAFC]">
                                <td className="p-2">
                                  <input
                                    type="text"
                                    value={item.owner}
                                    onChange={(e) => {
                                      const copy = [...momDraft.actionItems];
                                      copy[idx] = { ...item, owner: e.target.value };
                                      const next = { ...momDraft, actionItems: copy };
                                      setMomDraft(next);
                                      scheduleAutoSave('mom', next);
                                    }}
                                    className="w-full bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded px-1.5 py-1 text-[#0F172A] font-medium"
                                  />
                                </td>
                                <td className="p-2">
                                  <input
                                    type="text"
                                    value={item.task}
                                    onChange={(e) => {
                                      const copy = [...momDraft.actionItems];
                                      copy[idx] = { ...item, task: e.target.value };
                                      const next = { ...momDraft, actionItems: copy };
                                      setMomDraft(next);
                                      scheduleAutoSave('mom', next);
                                    }}
                                    className="w-full bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded px-1.5 py-1 text-[#0F172A]"
                                  />
                                </td>
                                <td className="p-2">
                                  <input
                                    type="text"
                                    value={item.deadline}
                                    onChange={(e) => {
                                      const copy = [...momDraft.actionItems];
                                      copy[idx] = { ...item, deadline: e.target.value };
                                      const next = { ...momDraft, actionItems: copy };
                                      setMomDraft(next);
                                      scheduleAutoSave('mom', next);
                                    }}
                                    className="w-full bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded px-1.5 py-1 text-[#475569] tabular-nums"
                                  />
                                </td>
                                <td className="p-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const copy = [...momDraft.actionItems];
                                      copy[idx] = {
                                        ...item,
                                        status: item.status === 'done' ? 'open' : 'done',
                                      };
                                      const next = { ...momDraft, actionItems: copy };
                                      setMomDraft(next);
                                      scheduleAutoSave('mom', next);
                                    }}
                                    className={`text-xs font-medium ${
                                      item.status === 'done'
                                        ? 'text-[#16A34A]'
                                        : 'text-[#D97706]'
                                    }`}
                                  >
                                    {item.status === 'done' ? 'Done' : 'Open'}
                                  </button>
                                </td>
                                <td className="p-2 text-center">
                                  <button
                                    type="button"
                                    aria-label="Delete action item"
                                    onClick={() => {
                                      const copy = momDraft.actionItems.filter((_, i) => i !== idx);
                                      const next = { ...momDraft, actionItems: copy };
                                      setMomDraft(next);
                                      scheduleAutoSave('mom', next);
                                    }}
                                    className="text-[#94A3B8] hover:text-[#DC2626]"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <EditableStringList
                      label="Open Questions"
                      items={momDraft.openQuestions}
                      onChange={(items) => {
                        const next = { ...momDraft, openQuestions: items };
                        setMomDraft(next);
                        scheduleAutoSave('mom', next);
                      }}
                    />
                  </div>
                )}
              </>
            )}

            {/* Chronological / Topic Timeline Editor */}
            {activeTab === 'timeline' && (
              <>
                {!timelineDraft ? (
                  <EmptyArtifactNotice
                    title="No Chronological Timeline generated yet"
                    hint="Select Topic Timeline above and click Generate Selected Outputs, or add milestones manually."
                    onCreateBlank={() => {
                      const blank: TimelineEntry[] = [
                        {
                          id: crypto.randomUUID(),
                          timestampSec: 0,
                          timestampFormatted: '00:00',
                          topic: 'Session Kickoff',
                          summary: '',
                          speaker: '',
                        },
                      ];
                      setTimelineDraft(blank);
                      scheduleAutoSave('timeline', { entries: blank });
                    }}
                  />
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#475569]">
                        Click any timestamp to jump to that moment in the transcript
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const next: TimelineEntry[] = [
                            ...timelineDraft,
                            {
                              id: crypto.randomUUID(),
                              timestampSec: 0,
                              timestampFormatted: '00:00',
                              topic: 'New Milestone',
                              summary: '',
                              speaker: '',
                            },
                          ];
                          setTimelineDraft(next);
                          scheduleAutoSave('timeline', { entries: next });
                        }}
                        className="text-xs font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Milestone
                      </button>
                    </div>

                    <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                      {timelineDraft.map((entry, idx) => (
                        <div key={entry.id || idx} className="p-4 space-y-2 hover:bg-[#F8FAFC]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 flex-1 min-w-0">
                              <button
                                type="button"
                                onClick={() => onJumpToTimestamp(entry.timestampSec)}
                                className="px-2 py-1 text-xs font-mono tabular-nums font-medium bg-[#EFF6FF] text-[#1D4ED8] rounded hover:bg-[#DBEAFE] transition-colors inline-flex items-center gap-1 shrink-0"
                                title="Jump to transcript timestamp"
                              >
                                <Clock className="w-3 h-3" />
                                {entry.timestampFormatted || formatSeconds(entry.timestampSec)}
                              </button>

                              <input
                                type="text"
                                value={entry.topic}
                                onChange={(e) => {
                                  const copy = [...timelineDraft];
                                  copy[idx] = { ...entry, topic: e.target.value };
                                  setTimelineDraft(copy);
                                  scheduleAutoSave('timeline', { entries: copy });
                                }}
                                className="flex-1 min-w-0 text-sm font-semibold text-[#0F172A] bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded px-1.5 py-0.5"
                              />
                            </div>

                            <div className="flex items-center gap-2">
                              <input
                                type="number"
                                min={0}
                                value={entry.timestampSec}
                                onChange={(e) => {
                                  const sec = Math.max(0, Number(e.target.value) || 0);
                                  const copy = [...timelineDraft];
                                  copy[idx] = {
                                    ...entry,
                                    timestampSec: sec,
                                    timestampFormatted: formatSeconds(sec),
                                  };
                                  setTimelineDraft(copy);
                                  scheduleAutoSave('timeline', { entries: copy });
                                }}
                                title="Seconds"
                                className="w-16 text-xs font-mono tabular-nums border border-[#E2E8F0] rounded px-1.5 py-1 bg-white"
                              />
                              <button
                                type="button"
                                aria-label="Remove milestone"
                                onClick={() => {
                                  const copy = timelineDraft.filter((_, i) => i !== idx);
                                  setTimelineDraft(copy);
                                  scheduleAutoSave('timeline', { entries: copy });
                                }}
                                className="text-[#94A3B8] hover:text-[#DC2626]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <textarea
                            value={entry.summary}
                            onChange={(e) => {
                              const copy = [...timelineDraft];
                              copy[idx] = { ...entry, summary: e.target.value };
                              setTimelineDraft(copy);
                              scheduleAutoSave('timeline', { entries: copy });
                            }}
                            rows={2}
                            placeholder="Milestone summary..."
                            className="w-full text-xs leading-relaxed text-[#475569] bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded p-1.5"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Video / Media Summary Editor */}
            {activeTab === 'videoSummary' && (
              <>
                {!videoDraft ? (
                  <EmptyArtifactNotice
                    title="No Video / Media Summary generated yet"
                    hint="Enable Video Summary above for lectures, demos, or recorded presentations."
                    onCreateBlank={() => {
                      const blank: VideoSummaryContent = {
                        overview: '',
                        chapters: [
                          {
                            id: crypto.randomUUID(),
                            timestampSec: 0,
                            timestampFormatted: '00:00',
                            title: 'Introduction',
                            summary: '',
                          },
                        ],
                        keyTakeaways: [''],
                      };
                      setVideoDraft(blank);
                      scheduleAutoSave('videoSummary', blank);
                    }}
                  />
                ) : (
                  <div className="space-y-6">
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#475569]">
                        Media Overview
                      </label>
                      <textarea
                        value={videoDraft.overview}
                        onChange={(e) => {
                          const next = { ...videoDraft, overview: e.target.value };
                          setVideoDraft(next);
                          scheduleAutoSave('videoSummary', next);
                        }}
                        rows={3}
                        className="w-full text-sm leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3 text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                      />
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#475569]">
                          Chapter Breakdown
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const nextChapters: VideoChapter[] = [
                              ...videoDraft.chapters,
                              {
                                id: crypto.randomUUID(),
                                timestampSec: 0,
                                timestampFormatted: '00:00',
                                title: 'New Chapter',
                                summary: '',
                              },
                            ];
                            const next = { ...videoDraft, chapters: nextChapters };
                            setVideoDraft(next);
                            scheduleAutoSave('videoSummary', next);
                          }}
                          className="text-xs font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Chapter
                        </button>
                      </div>

                      <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                        {videoDraft.chapters.map((ch, idx) => (
                          <div key={ch.id || idx} className="p-3.5 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-1">
                                <button
                                  type="button"
                                  onClick={() => onJumpToTimestamp(ch.timestampSec)}
                                  className="px-2 py-0.5 text-xs font-mono tabular-nums font-medium bg-[#EFF6FF] text-[#1D4ED8] rounded hover:bg-[#DBEAFE]"
                                >
                                  {ch.timestampFormatted || formatSeconds(ch.timestampSec)}
                                </button>
                                <input
                                  type="text"
                                  value={ch.title}
                                  onChange={(e) => {
                                    const copy = [...videoDraft.chapters];
                                    copy[idx] = { ...ch, title: e.target.value };
                                    const next = { ...videoDraft, chapters: copy };
                                    setVideoDraft(next);
                                    scheduleAutoSave('videoSummary', next);
                                  }}
                                  className="flex-1 text-sm font-semibold text-[#0F172A] bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded px-1.5 py-0.5"
                                />
                              </div>
                              <button
                                type="button"
                                aria-label="Delete chapter"
                                onClick={() => {
                                  const copy = videoDraft.chapters.filter((_, i) => i !== idx);
                                  const next = { ...videoDraft, chapters: copy };
                                  setVideoDraft(next);
                                  scheduleAutoSave('videoSummary', next);
                                }}
                                className="text-[#94A3B8] hover:text-[#DC2626]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <textarea
                              value={ch.summary}
                              onChange={(e) => {
                                const copy = [...videoDraft.chapters];
                                copy[idx] = { ...ch, summary: e.target.value };
                                const next = { ...videoDraft, chapters: copy };
                                setVideoDraft(next);
                                scheduleAutoSave('videoSummary', next);
                              }}
                              rows={2}
                              className="w-full text-xs text-[#475569] bg-transparent border border-transparent focus:border-[#CBD5E1] focus:bg-white rounded p-1.5"
                            />
                          </div>
                        ))}
                      </div>
                    </div>

                    <EditableStringList
                      label="Key Takeaways"
                      items={videoDraft.keyTakeaways}
                      onChange={(items) => {
                        const next = { ...videoDraft, keyTakeaways: items };
                        setVideoDraft(next);
                        scheduleAutoSave('videoSummary', next);
                      }}
                    />
                  </div>
                )}
              </>
            )}

            {/* Custom / Freeform Notes Editor */}
            {activeTab === 'custom' && (
              <>
                {!customDraft ? (
                  <EmptyArtifactNotice
                    title="No Custom Notes generated yet"
                    hint="Enable Custom Notes above, select a preset or custom prompt, and generate."
                    onCreateBlank={() => {
                      const blank: CustomArtifactContent = {
                        preset: customPreset,
                        prompt: customPrompt,
                        markdown: '',
                      };
                      setCustomDraft(blank);
                      scheduleAutoSave('custom', blank);
                    }}
                  />
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs text-[#475569]">
                      <span className="font-semibold text-[#0F172A]">
                        Editable Markdown Notes
                      </span>
                      <span>Preset: {customDraft.preset}</span>
                    </div>
                    <textarea
                      value={customDraft.markdown}
                      onChange={(e) => {
                        const next = { ...customDraft, markdown: e.target.value };
                        setCustomDraft(next);
                        scheduleAutoSave('custom', next);
                      }}
                      rows={16}
                      placeholder="Write or refine your custom notes in Markdown..."
                      className="w-full text-sm font-mono leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-4 text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                    />
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
};

const SynthesisLoadingState: React.FC<{ selectedOutputs: SelectedOutputs }> = ({
  selectedOutputs,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const activeItems = ARTIFACT_TABS.filter((t) => selectedOutputs[t.id]);

  return (
    <div className="rounded-[20px] border border-[#E2E8F0] bg-[#F8FAFC] p-6 sm:p-8 space-y-6">
      <div className="flex items-center gap-4">
        {/* Smooth Dual-Ring Precision Orbital Loader */}
        <div className="relative w-11 h-11 shrink-0 flex items-center justify-center">
          <motion.div
            animate={shouldReduceMotion ? undefined : { rotate: 360 }}
            transition={{ repeat: Infinity, duration: 1.4, ease: 'linear' }}
            className="w-11 h-11 rounded-full border-2 border-[#E2E8F0] border-t-[#0F172A] border-r-[#1D4ED8]"
          />
          <motion.div
            animate={shouldReduceMotion ? undefined : { scale: [0.85, 1.05, 0.85], opacity: [0.6, 1, 0.6] }}
            transition={{ repeat: Infinity, duration: 1.8, ease: 'easeInOut' }}
            className="absolute w-3.5 h-3.5 rounded-full bg-[#0F172A]"
          />
        </div>

        <div className="space-y-1">
          <div className="text-sm font-semibold text-[#0F172A]">
            Synthesizing your intelligence artifacts
          </div>
          <p className="text-xs text-[#475569]">
            Structuring grounded summaries, decisions, timestamps, and editable notes from your
            transcript.
          </p>
        </div>
      </div>

      {/* Active Deliverable Progress Stream */}
      {activeItems.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {activeItems.map((item, idx) => (
            <div
              key={item.id}
              className="bg-white border border-[#E2E8F0] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3"
            >
              <span className="text-xs font-medium text-[#0F172A]">{item.label}</span>
              <div className="w-16 h-1.5 bg-[#F1F5F9] rounded-full overflow-hidden">
                <motion.div
                  animate={shouldReduceMotion ? { x: '0%' } : { x: ['-60%', '140%'] }}
                  transition={
                    shouldReduceMotion
                      ? undefined
                      : {
                          repeat: Infinity,
                          duration: 1.3,
                          delay: idx * 0.16,
                          ease: 'easeInOut',
                        }
                  }
                  className="h-full w-1/2 rounded-full bg-[#1D4ED8]"
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Smooth Shimmer Preview Lines */}
      <div className="space-y-3 pt-1">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="relative overflow-hidden rounded-xl bg-white border border-[#E2E8F0] p-4 space-y-2"
          >
            <div className="h-3 w-1/3 rounded-full bg-[#E2E8F0]" />
            <div className="h-2.5 w-full rounded-full bg-[#F1F5F9]" />
            <div className="h-2.5 w-4/5 rounded-full bg-[#F1F5F9]" />
            {!shouldReduceMotion && (
              <motion.div
                animate={{ x: ['-100%', '200%'] }}
                transition={{
                  repeat: Infinity,
                  duration: 1.6,
                  delay: row * 0.18,
                  ease: 'easeInOut',
                }}
                className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/70 to-transparent"
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

const EmptyArtifactNotice: React.FC<{
  title: string;
  hint: string;
  onCreateBlank: () => void;
}> = ({ title, hint, onCreateBlank }) => (
  <div className="py-14 px-6 text-center border border-dashed border-[#CBD5E1] rounded-2xl bg-[#F8FAFC] space-y-2.5">
    <FileText className="w-5 h-5 text-[#64748B] mx-auto" />
    <div className="text-sm font-medium text-[#0F172A]">{title}</div>
    <p className="text-xs text-[#475569] max-w-md mx-auto">{hint}</p>
    <button
      type="button"
      onClick={onCreateBlank}
      className="px-4 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors cursor-pointer"
    >
      Start Blank Editable Draft
    </button>
  </div>
);

const EditableStringList: React.FC<{
  label: string;
  items: string[];
  onChange: (next: string[]) => void;
}> = ({ label, items, onChange }) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between">
      <span className="text-xs font-semibold text-[#475569]">{label}</span>
      <button
        type="button"
        onClick={() => onChange([...items, ''])}
        className="text-xs font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1 cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
        Add Item
      </button>
    </div>
    <div className="space-y-1.5">
      {items.map((item, idx) => (
        <div key={idx} className="flex items-center gap-2">
          <input
            type="text"
            value={item}
            onChange={(e) => {
              const copy = [...items];
              copy[idx] = e.target.value;
              onChange(copy);
            }}
            className="flex-1 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-1.5 text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
          />
          <button
            type="button"
            aria-label="Remove item"
            onClick={() => onChange(items.filter((_, i) => i !== idx))}
            className="text-[#94A3B8] hover:text-[#DC2626] p-1 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  </div>
);
