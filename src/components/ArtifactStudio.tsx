import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  BookmarkCheck,
  Check,
  Clock,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Printer,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type {
  ActionItem,
  ArtifactType,
  CustomArtifactContent,
  CustomTemplateDTO,
  GeneratedArtifactDTO,
  MomArtifactContent,
  SelectedOutputs,
  SessionDTO,
  SystemCapabilities,
  TemplateSourceFormat,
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
import { getDirectBackendUrl, parseJsonSafe } from '../lib/api';
import { loadGuestTemplates, saveGuestTemplates } from '../lib/guestStorage';

interface ArtifactStudioProps {
  session: SessionDTO;
  segments: TranscriptSegmentDTO[];
  artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>;
  capabilities: SystemCapabilities | null;
  isAuthenticated: boolean;
  authUserId?: string;
  isGenerating: boolean;
  onUpdateOutputsConfig: (patch: {
    selectedOutputs?: SelectedOutputs;
    customPreset?: string;
    customPrompt?: string;
  }) => Promise<void>;
  onGenerate: (
    outputs: SelectedOutputs,
    customPreset: string,
    customPrompt: string,
    customTemplateContent?: string,
    customTemplateName?: string
  ) => Promise<void>;
  onSaveArtifact: (
    type: ArtifactType,
    content: GeneratedArtifactDTO['content']
  ) => Promise<void>;
  onJumpToTimestamp: (seconds: number) => void;
  onShowToast?: (payload: {
    title: string;
    description?: string;
    variant?: 'success' | 'info';
  }) => void;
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
  isAuthenticated,
  authUserId,
  isGenerating,
  onUpdateOutputsConfig,
  onGenerate,
  onSaveArtifact,
  onJumpToTimestamp,
  onShowToast,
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

  // Saved Custom Templates: user account DB when authenticated, browser localStorage when guest
  const [savedTemplates, setSavedTemplates] = useState<CustomTemplateDTO[]>(() =>
    !isAuthenticated && typeof window !== 'undefined' ? loadGuestTemplates() : []
  );
  const [templatePanelOpen, setTemplatePanelOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [tplNameDraft, setTplNameDraft] = useState('');
  const [tplPromptDraft, setTplPromptDraft] = useState('');
  const [tplContentDraft, setTplContentDraft] = useState('');
  const [tplFormatDraft, setTplFormatDraft] = useState<TemplateSourceFormat>('custom');
  const [tplFileNameDraft, setTplFileNameDraft] = useState<string | undefined>(undefined);
  const [tplMimeTypeDraft, setTplMimeTypeDraft] = useState<string | undefined>(undefined);
  const [stagedTemplateKeyDraft, setStagedTemplateKeyDraft] = useState<string | undefined>(undefined);
  const [guestBinaryBase64Draft, setGuestBinaryBase64Draft] = useState<string | undefined>(undefined);
  const [isParsingTemplateFile, setIsParsingTemplateFile] = useState(false);
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);
  const [downloadingFormat, setDownloadingFormat] = useState<'original' | 'pdf' | null>(null);
  const [customEditorMode, setCustomEditorMode] = useState<'fields' | 'markdown'>('fields');
  const [templateError, setTemplateError] = useState<string | null>(null);
  const templateFileInputRef = useRef<HTMLInputElement | null>(null);

  // Local editable drafts synced from artifacts
  const [momDraft, setMomDraft] = useState<MomArtifactContent | null>(null);
  const [timelineDraft, setTimelineDraft] = useState<TimelineEntry[] | null>(null);
  const [videoDraft, setVideoDraft] = useState<VideoSummaryContent | null>(null);
  const [customDraft, setCustomDraft] = useState<CustomArtifactContent | null>(null);

  const debounceRef = useRef<number | null>(null);

  // Load templates strictly scoped to current auth state (DB for signed-in users, localStorage for guests)
  useEffect(() => {
    let cancelled = false;
    const syncTemplates = async () => {
      if (!isAuthenticated) {
        if (!cancelled) {
          setSavedTemplates(loadGuestTemplates());
        }
        return;
      }

      try {
        const res = await fetch('/api/templates', { credentials: 'include' });
        if (!res.ok) {
          if (!cancelled) setSavedTemplates([]);
          return;
        }
        const data = await parseJsonSafe<{ templates?: CustomTemplateDTO[] }>(res);
        const dbList: CustomTemplateDTO[] = Array.isArray(data.templates)
          ? data.templates
          : [];
        if (!cancelled) {
          setSavedTemplates(
            [...dbList].sort(
              (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
            )
          );
        }
      } catch {
        if (!cancelled) setSavedTemplates([]);
      }
    };
    syncTemplates();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, authUserId]);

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

  const activeSavedTemplate = useMemo(
    () => savedTemplates.find((t) => t.id === customPreset) || null,
    [savedTemplates, customPreset]
  );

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

  const ensureCustomOutputEnabled = async () => {
    if (!selectedOutputs.custom) {
      const next = { ...selectedOutputs, custom: true };
      setSelectedOutputs(next);
      await onUpdateOutputsConfig({ selectedOutputs: next });
    }
  };

  const handlePresetChange = async (presetId: string) => {
    const saved = savedTemplates.find((t) => t.id === presetId);
    if (saved) {
      setCustomPreset(saved.id);
      setCustomPrompt(saved.prompt);
      await onUpdateOutputsConfig({
        customPreset: saved.id,
        customPrompt: saved.prompt,
      });
      return;
    }

    const found = CUSTOM_PRESETS.find((p) => p.id === presetId);
    const nextPrompt = found && found.prompt ? found.prompt : customPrompt;
    setCustomPreset(presetId);
    setCustomPrompt(nextPrompt);
    await onUpdateOutputsConfig({ customPreset: presetId, customPrompt: nextPrompt });
  };

  const openNewTemplateBuilder = async () => {
    await ensureCustomOutputEnabled();
    setTemplateError(null);
    setEditingTemplateId(null);
    setTplNameDraft('');
    setTplPromptDraft(customPrompt || '');
    setTplContentDraft(
      '## Summary\n\n## Key Topics\n- \n\n## Decisions & Action Items\n| Owner | Task | Deadline |\n| --- | --- | --- |\n| | | |'
    );
    setTplFormatDraft('custom');
    setTplFileNameDraft(undefined);
    setTplMimeTypeDraft(undefined);
    setStagedTemplateKeyDraft(undefined);
    setGuestBinaryBase64Draft(undefined);
    setTemplatePanelOpen(true);
  };

  const openEditTemplateBuilder = async (tpl: CustomTemplateDTO) => {
    await ensureCustomOutputEnabled();
    setTemplateError(null);
    setEditingTemplateId(tpl.id);
    setTplNameDraft(tpl.name);
    setTplPromptDraft(tpl.prompt);
    setTplContentDraft(tpl.templateContent);
    setTplFormatDraft(tpl.sourceFormat);
    setTplFileNameDraft(tpl.originalFileName);
    setTplMimeTypeDraft(tpl.originalMimeType);
    setStagedTemplateKeyDraft(undefined);
    setGuestBinaryBase64Draft(tpl.guestBinaryBase64);
    setTemplatePanelOpen(true);
  };

  const handleTemplateFileSelected = async (file: File | undefined) => {
    if (!file) return;
    await ensureCustomOutputEnabled();
    setTemplateError(null);
    setIsParsingTemplateFile(true);
    setTemplatePanelOpen(true);

    try {
      const formData = new FormData();
      formData.append('templateFile', file);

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
          // proceed cleanly without direct bearer
        }
      }

      const headers: Record<string, string> = {};
      if (directBearer) {
        headers.Authorization = `Bearer ${directBearer}`;
      }

      const res = await fetch(
        `${directBase}/api/templates/parse-file${isAuthenticated ? '' : '?guest=1'}`,
        {
          method: 'POST',
          credentials: 'include',
          headers,
          body: formData,
        }
      );
      const data = await parseJsonSafe<any>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not parse uploaded template file.');
      }

      setEditingTemplateId(null);
      setTplNameDraft(data.name || file.name.replace(/\.[^.]+$/, ''));
      setTplPromptDraft(data.prompt || '');
      setTplContentDraft(data.templateContent || data.rawExtractedText || '');
      setTplFormatDraft(data.sourceFormat || 'txt');
      setTplFileNameDraft(data.originalFileName || file.name);
      setTplMimeTypeDraft(data.originalMimeType || file.type);
      setStagedTemplateKeyDraft(data.stagedTemplateKey || undefined);
      setGuestBinaryBase64Draft(data.guestBinaryBase64 || undefined);
      onShowToast?.({
        title: data.hasStyledBinary
          ? 'Styled template ready'
          : 'Template file parsed',
        description: data.hasStyledBinary
          ? `Preserved colors & layout from ${file.name}. Save to fill & download as .${data.sourceFormat}.`
          : `Extracted structure from ${file.name}. Review and save it to your presets.`,
        variant: 'info',
      });
    } catch (err) {
      setTemplateError((err as Error).message);
    } finally {
      setIsParsingTemplateFile(false);
      if (templateFileInputRef.current) {
        templateFileInputRef.current.value = '';
      }
    }
  };

  const handleSaveCustomTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = tplNameDraft.trim();
    const cleanPrompt = tplPromptDraft.trim();
    const cleanContent = tplContentDraft.trim();

    if (!cleanName) {
      setTemplateError('Please enter a name for this template preset.');
      return;
    }
    if (!cleanPrompt && !cleanContent) {
      setTemplateError('Provide synthesis instructions or template sections.');
      return;
    }

    setTemplateError(null);
    setIsSavingTemplate(true);
    const now = new Date().toISOString();
    const fallbackPrompt =
      cleanPrompt ||
      `Synthesize the transcript following the "${cleanName}" template structure accurately.`;

    try {
      let savedTpl: CustomTemplateDTO;

      if (isAuthenticated) {
        const res = await fetch('/api/templates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            id: editingTemplateId || undefined,
            name: cleanName,
            prompt: fallbackPrompt,
            templateContent: cleanContent,
            sourceFormat: tplFormatDraft,
            originalFileName: tplFileNameDraft,
            originalMimeType: tplMimeTypeDraft,
            stagedTemplateKey: stagedTemplateKeyDraft,
          }),
        });
        const data = await parseJsonSafe<{ template?: CustomTemplateDTO; error?: string }>(res);
        if (!res.ok || !data.template) {
          throw new Error(data.error || 'Failed to save template to your account.');
        }
        savedTpl = data.template;
        setSavedTemplates([
          savedTpl,
          ...savedTemplates.filter((t) => t.id !== savedTpl.id),
        ]);
      } else {
        const existingTpl = editingTemplateId
          ? savedTemplates.find((t) => t.id === editingTemplateId)
          : undefined;
        const binBase64 = guestBinaryBase64Draft ?? existingTpl?.guestBinaryBase64;
        savedTpl = {
          id:
            editingTemplateId ||
            `tpl-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now()}`,
          name: cleanName,
          prompt: fallbackPrompt,
          templateContent: cleanContent,
          sourceFormat: tplFormatDraft,
          originalFileName: tplFileNameDraft,
          originalMimeType: tplMimeTypeDraft,
          hasStyledBinary: Boolean(binBase64),
          guestBinaryBase64: binBase64,
          createdAt: existingTpl?.createdAt || now,
          updatedAt: now,
        };
        const updatedList = [
          savedTpl,
          ...savedTemplates.filter((t) => t.id !== savedTpl.id),
        ];
        saveGuestTemplates(updatedList);
        setSavedTemplates(updatedList);
      }

      // Select it as the active preset immediately
      const nextOutputs = { ...selectedOutputs, custom: true };
      setSelectedOutputs(nextOutputs);
      setCustomPreset(savedTpl.id);
      setCustomPrompt(savedTpl.prompt);
      await onUpdateOutputsConfig({
        selectedOutputs: nextOutputs,
        customPreset: savedTpl.id,
        customPrompt: savedTpl.prompt,
      });

      setTemplatePanelOpen(false);
      setEditingTemplateId(null);
      setStagedTemplateKeyDraft(undefined);
      setGuestBinaryBase64Draft(undefined);
      onShowToast?.({
        title: 'Template saved',
        description: isAuthenticated
          ? `"${savedTpl.name}" saved to your account database.`
          : `"${savedTpl.name}" saved to your browser local storage.`,
        variant: 'success',
      });
    } catch (err) {
      setTemplateError((err as Error).message);
    } finally {
      setIsSavingTemplate(false);
    }
  };

  const handleDownloadStyledOutput = async (targetFormat: 'original' | 'pdf' = 'original') => {
    if (!customDraft) return;
    setDownloadingFormat(targetFormat);
    try {
      if (debounceRef.current) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      await onSaveArtifact('custom', customDraft);

      let res: Response;
      if (isAuthenticated) {
        const query = targetFormat === 'pdf' ? '?format=pdf' : '';
        res = await fetch(
          `/api/sessions/${session.id}/artifacts/custom/download${query}`,
          { credentials: 'include' }
        );
      } else {
        const tplId = customDraft.templateId || customPreset || session.customPreset || '';
        const matchingTpl = savedTemplates.find((t) => t.id === tplId);
        res = await fetch(`${getDirectBackendUrl()}/api/guest/artifacts/custom/download`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionTitle: session.title,
            content: customDraft,
            templateName: matchingTpl?.name || customDraft.preset,
            sourceFormat: matchingTpl?.sourceFormat || customDraft.sourceFormat,
            originalFileName: matchingTpl?.originalFileName || customDraft.originalFileName,
            guestTemplateBinaryBase64: matchingTpl?.guestBinaryBase64,
            format: targetFormat === 'pdf' ? 'pdf' : 'original',
          }),
        });
      }

      if (!res.ok) {
        const errData = await parseJsonSafe<{ error?: string }>(res).catch(() => ({ error: undefined }));
        throw new Error(errData.error || 'Could not generate styled template download.');
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const fileMatch = disposition.match(/filename="([^"]+)"/i);
      const ext = targetFormat === 'pdf' ? 'pdf' : customDraft.sourceFormat || 'docx';
      const fallbackSlug =
        (customDraft.originalFileName || customDraft.preset || 'template')
          .replace(/\.[^.]+$/, '')
          .replace(/[^a-zA-Z0-9._-]+/g, '-') || 'template';
      const filename = fileMatch?.[1] || `${fallbackSlug}-filled.${ext}`;

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);

      onShowToast?.({
        title: targetFormat === 'pdf' ? 'PDF downloaded' : 'Styled document downloaded',
        description:
          targetFormat === 'pdf'
            ? `Downloaded ${filename} rendered from your filled template.`
            : `Downloaded ${filename} with original colors and formatting preserved.`,
        variant: 'success',
      });
    } catch (err) {
      onShowToast?.({
        title: 'Download failed',
        description: (err as Error).message,
        variant: 'info',
      });
    } finally {
      setDownloadingFormat(null);
    }
  };

  const handleDeleteCustomTemplate = async (tpl: CustomTemplateDTO) => {
    if (isAuthenticated) {
      try {
        await fetch(`/api/templates/${encodeURIComponent(tpl.id)}`, {
          method: 'DELETE',
          credentials: 'include',
        });
      } catch {
        // ignore network error; still remove from view
      }
      setSavedTemplates((prev) => prev.filter((t) => t.id !== tpl.id));
    } else {
      const updatedList = savedTemplates.filter((t) => t.id !== tpl.id);
      setSavedTemplates(updatedList);
      saveGuestTemplates(updatedList);
    }

    if (customPreset === tpl.id) {
      const fallback = CUSTOM_PRESETS[0];
      setCustomPreset(fallback.id);
      setCustomPrompt(fallback.prompt);
      await onUpdateOutputsConfig({
        customPreset: fallback.id,
        customPrompt: fallback.prompt,
      });
    }
    onShowToast?.({
      title: 'Template removed',
      description: isAuthenticated
        ? `Removed "${tpl.name}" from your account.`
        : `Removed "${tpl.name}" from browser local storage.`,
      variant: 'info',
    });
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
            {capabilities?.llmModel || 'openai/gpt-oss-20b · openai/gpt-oss-120b'}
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

        {/* Custom Template Quick Actions (Always Accessible in Output Selection & AI Synthesis) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openNewTemplateBuilder}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-[#1D4ED8]" />
              Create Custom Template
            </button>

            <input
              ref={templateFileInputRef}
              type="file"
              accept=".pdf,.docx,.doc,.xlsx,.xlsm,.xls,.csv,.tsv,.txt,.md"
              className="hidden"
              onChange={(e) => handleTemplateFileSelected(e.target.files?.[0])}
            />
            <button
              type="button"
              disabled={isParsingTemplateFile}
              onClick={() => templateFileInputRef.current?.click()}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isParsingTemplateFile ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
              ) : (
                <Upload className="w-3.5 h-3.5 text-[#1D4ED8]" />
              )}
              {isParsingTemplateFile ? 'Parsing Template...' : 'Upload Template (PDF, Word, Excel, TXT)'}
            </button>
          </div>

          {savedTemplates.length > 0 && (
            <span className="text-[11px] text-[#475569] inline-flex items-center gap-1">
              <BookmarkCheck className="w-3.5 h-3.5 text-[#16A34A]" />
              {savedTemplates.length} saved {savedTemplates.length === 1 ? 'preset' : 'presets'}{' '}
              ({isAuthenticated ? 'Account' : 'Local Storage'})
            </span>
          )}
        </div>

        {/* Create / Upload Custom Template Studio Drawer */}
        {templatePanelOpen && (
          <form
            onSubmit={handleSaveCustomTemplate}
            className="p-4 bg-[#F8FAFC] border border-[#CBD5E1] rounded-2xl space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileUp className="w-4 h-4 text-[#1D4ED8]" />
                <span className="text-xs font-semibold text-[#0F172A]">
                  {editingTemplateId ? 'Edit Saved Template' : 'Create or Import Custom Template'}
                </span>
                {tplFormatDraft !== 'custom' && (
                  <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]">
                    {tplFormatDraft}
                  </span>
                )}
                {tplFileNameDraft && (
                  <span className="text-[11px] text-[#64748B] truncate max-w-[180px]">
                    {tplFileNameDraft}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setTemplatePanelOpen(false);
                  setTemplateError(null);
                }}
                aria-label="Close template builder"
                className="text-[#64748B] hover:text-[#0F172A] p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {templateError && (
              <div className="px-3 py-2 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-xl">
                {templateError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[#475569]">
                  Template Preset Name
                </label>
                <input
                  type="text"
                  value={tplNameDraft}
                  onChange={(e) => setTplNameDraft(e.target.value)}
                  placeholder="e.g., Weekly Client Status Report"
                  className="w-full text-xs bg-white border border-[#E2E8F0] rounded-xl px-3 py-2 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                />
              </div>

              <div className="space-y-1 flex flex-col justify-end">
                <button
                  type="button"
                  disabled={isParsingTemplateFile}
                  onClick={() => templateFileInputRef.current?.click()}
                  className="w-full px-3 py-2 text-xs font-medium bg-white border border-dashed border-[#94A3B8] text-[#0F172A] rounded-xl hover:bg-[#EFF6FF] hover:border-[#1D4ED8] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  {isParsingTemplateFile
                    ? 'Extracting PDF / Word / Excel / TXT...'
                    : 'Import from PDF, DOCX, XLSX, CSV, or TXT'}
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#475569]">
                AI Synthesis Instructions
              </label>
              <textarea
                value={tplPromptDraft}
                onChange={(e) => setTplPromptDraft(e.target.value)}
                rows={2}
                placeholder="Tell the AI how to summarize or extract fields from the transcript..."
                className="w-full text-xs bg-white border border-[#E2E8F0] rounded-xl p-2.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#475569]">
                Template Sections / Columns Blueprint (Markdown or Field Outline)
              </label>
              <textarea
                value={tplContentDraft}
                onChange={(e) => setTplContentDraft(e.target.value)}
                rows={5}
                placeholder="Paste or edit headings, checklists, or Markdown table columns..."
                className="w-full text-xs font-mono bg-white border border-[#E2E8F0] rounded-xl p-2.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-[#64748B]">
                {isAuthenticated
                  ? 'Saves to your personal Account Database'
                  : 'Saves locally in your browser (sign in to sync across devices)'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTemplatePanelOpen(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingTemplate || isParsingTemplateFile}
                  className="px-4 py-1.5 text-xs font-medium bg-[#1D4ED8] text-white rounded-full hover:bg-[#1E40AF] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BookmarkCheck className="w-3.5 h-3.5" />
                  {isSavingTemplate
                    ? 'Saving Template...'
                    : isAuthenticated
                      ? 'Save Template to Account'
                      : 'Save Template Locally'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Custom Notes Preset & Prompt */}
        {selectedOutputs.custom && (
          <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#0F172A]">Custom Output Preset</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={customPreset}
                  onChange={(e) => handlePresetChange(e.target.value)}
                  className="text-xs bg-white border border-[#E2E8F0] rounded-full px-3 py-1 text-[#0F172A] max-w-[240px]"
                >
                  {savedTemplates.length > 0 && (
                    <optgroup label="Saved Custom Templates">
                      {savedTemplates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} ({tpl.sourceFormat.toUpperCase()})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Built-in Presets">
                    {CUSTOM_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                </select>

                {activeSavedTemplate && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditTemplateBuilder(activeSavedTemplate)}
                      title="Edit selected template"
                      className="p-1.5 rounded-full bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCustomTemplate(activeSavedTemplate)}
                      title="Delete selected template"
                      className="p-1.5 rounded-full bg-white border border-[#E2E8F0] text-[#94A3B8] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <textarea
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              onBlur={() => onUpdateOutputsConfig({ customPrompt })}
              rows={2}
              placeholder="Enter custom instructions for the AI synthesis..."
              className="w-full text-xs bg-white border border-[#E2E8F0] rounded-xl p-2.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
            />

            {activeSavedTemplate?.templateContent && (
              <div className="bg-white border border-[#E2E8F0] rounded-xl p-2.5 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-[#475569]">
                  <span className="font-medium text-[#0F172A]">
                    Active Template Blueprint ({activeSavedTemplate.sourceFormat.toUpperCase()})
                  </span>
                  {activeSavedTemplate.originalFileName && (
                    <span className="truncate max-w-[200px] text-[#64748B]">
                      {activeSavedTemplate.originalFileName}
                    </span>
                  )}
                </div>
                <pre className="text-[11px] font-mono text-[#475569] whitespace-pre-wrap max-h-24 overflow-y-auto leading-relaxed">
                  {activeSavedTemplate.templateContent}
                </pre>
              </div>
            )}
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
              onGenerate(
                selectedOutputs,
                customPreset,
                customPrompt,
                activeSavedTemplate?.templateContent,
                activeSavedTemplate?.name
              )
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
          {customDraft?.hasStyledOutput && customDraft.sourceFormat && (
            <>
              <button
                type="button"
                disabled={downloadingFormat !== null}
                onClick={() => handleDownloadStyledOutput('original')}
                className="px-3.5 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-full hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                {downloadingFormat === 'original' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {customDraft.sourceFormat.toUpperCase()}
              </button>
              {customDraft.sourceFormat !== 'pdf' && (
                <button
                  type="button"
                  disabled={downloadingFormat !== null}
                  onClick={() => handleDownloadStyledOutput('pdf')}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] disabled:opacity-60 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  {downloadingFormat === 'pdf' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Template PDF
                </button>
              )}
            </>
          )}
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
            Print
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

            {/* Custom / Freeform Notes & Styled Template Editor */}
            {activeTab === 'custom' && (
              <>
                {!customDraft ? (
                  <EmptyArtifactNotice
                    title="No Custom Notes generated yet"
                    hint="Enable Custom Notes above, select a preset or upload a styled Word/Excel/PDF template, and generate."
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
                ) : customDraft.hasStyledOutput &&
                  customDraft.filledFields &&
                  customDraft.filledFields.length > 0 ? (
                  <div className="space-y-4">
                    {/* Styled Original Document Banner + Download */}
                    <div className="p-4 bg-[#EFF6FF] border border-[#BFDBFE] rounded-2xl flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-[#0F172A]">
                            Filled Inside Original Template
                          </span>
                          <span className="px-2 py-0.5 text-[10px] font-semibold uppercase rounded-full bg-white text-[#1D4ED8] border border-[#BFDBFE]">
                            .{customDraft.sourceFormat || 'docx'}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#475569] truncate">
                          {customDraft.originalFileName || customDraft.preset} · Colors, fonts,
                          borders, and layout preserved
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-[#BFDBFE] rounded-full">
                          <button
                            type="button"
                            onClick={() => setCustomEditorMode('fields')}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-full cursor-pointer ${
                              customEditorMode === 'fields'
                                ? 'bg-[#0F172A] text-white'
                                : 'text-[#475569]'
                            }`}
                          >
                            Template Fields
                          </button>
                          <button
                            type="button"
                            onClick={() => setCustomEditorMode('markdown')}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-full cursor-pointer ${
                              customEditorMode === 'markdown'
                                ? 'bg-[#0F172A] text-white'
                                : 'text-[#475569]'
                            }`}
                          >
                            Summary View
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={downloadingFormat !== null}
                          onClick={() => handleDownloadStyledOutput('original')}
                          className="px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-full hover:bg-[#1E40AF] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          {downloadingFormat === 'original' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          Download Filled .{(customDraft.sourceFormat || 'docx').toUpperCase()}
                        </button>

                        {customDraft.sourceFormat !== 'pdf' && (
                          <button
                            type="button"
                            disabled={downloadingFormat !== null}
                            onClick={() => handleDownloadStyledOutput('pdf')}
                            className="px-4 py-2 text-xs font-semibold bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                          >
                            {downloadingFormat === 'pdf' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            Download as PDF
                          </button>
                        )}
                      </div>
                    </div>

                    {customEditorMode === 'fields' ? (
                      <div className="space-y-3">
                        {customDraft.filledFields.map((field, idx) => (
                          <div
                            key={field.slotId}
                            className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-xs font-semibold text-[#0F172A]">
                                {field.label}
                              </label>
                              <span className="text-[10px] font-mono text-[#64748B]">
                                {field.slotId}
                              </span>
                            </div>
                            <textarea
                              value={field.value}
                              rows={field.value.length > 140 || field.value.includes('\n') ? 3 : 2}
                              onChange={(e) => {
                                const updatedFields = [...(customDraft.filledFields || [])];
                                updatedFields[idx] = { ...field, value: e.target.value };
                                const next: CustomArtifactContent = {
                                  ...customDraft,
                                  filledFields: updatedFields,
                                };
                                setCustomDraft(next);
                                scheduleAutoSave('custom', next);
                              }}
                              className="w-full text-xs leading-relaxed bg-white border border-[#E2E8F0] rounded-lg p-2.5 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                            />
                          </div>
                        ))}

                        {customDraft.tableAppends &&
                          Object.entries(customDraft.tableAppends).map(([tableIdx, rows]) =>
                            rows.length > 0 ? (
                              <div
                                key={tableIdx}
                                className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl space-y-2"
                              >
                                <div className="text-xs font-semibold text-[#0F172A]">
                                  Additional Styled Rows · Table {Number(tableIdx) + 1}
                                </div>
                                <div className="space-y-2">
                                  {rows.map((rowVals, rIdx) => (
                                    <div key={rIdx} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                      {rowVals.map((cellVal, cIdx) => (
                                        <input
                                          key={cIdx}
                                          type="text"
                                          value={cellVal}
                                          onChange={(e) => {
                                            const copyAppends = { ...(customDraft.tableAppends || {}) };
                                            const tableRows = copyAppends[tableIdx].map((r) => [...r]);
                                            tableRows[rIdx][cIdx] = e.target.value;
                                            copyAppends[tableIdx] = tableRows;
                                            const next: CustomArtifactContent = {
                                              ...customDraft,
                                              tableAppends: copyAppends,
                                            };
                                            setCustomDraft(next);
                                            scheduleAutoSave('custom', next);
                                          }}
                                          className="text-xs bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-1.5 text-[#0F172A]"
                                        />
                                      ))}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : null
                          )}
                      </div>
                    ) : (
                      <textarea
                        value={customDraft.markdown}
                        onChange={(e) => {
                          const next = { ...customDraft, markdown: e.target.value };
                          setCustomDraft(next);
                          scheduleAutoSave('custom', next);
                        }}
                        rows={14}
                        placeholder="Write or refine summary notes in Markdown..."
                        className="w-full text-sm font-mono leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-4 text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                      />
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
                      <span className="font-semibold text-[#0F172A]">
                        Editable Markdown Notes
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <span>Preset: {customDraft.preset}</span>
                        {customDraft.hasStyledOutput && customDraft.sourceFormat && (
                          <button
                            type="button"
                            disabled={downloadingFormat !== null}
                            onClick={() => handleDownloadStyledOutput('original')}
                            className="px-3 py-1 text-xs font-medium bg-[#1D4ED8] text-white rounded-full hover:bg-[#1E40AF] disabled:opacity-60 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {downloadingFormat === 'original' ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Download className="w-3 h-3" />
                            )}
                            Download .{customDraft.sourceFormat.toUpperCase()}
                          </button>
                        )}
                        {customDraft.sourceFormat !== 'pdf' && (
                          <button
                            type="button"
                            disabled={downloadingFormat !== null}
                            onClick={() => handleDownloadStyledOutput('pdf')}
                            className="px-3 py-1 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] disabled:opacity-60 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {downloadingFormat === 'pdf' ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Download className="w-3 h-3" />
                            )}
                            Download as PDF
                          </button>
                        )}
                      </div>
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
