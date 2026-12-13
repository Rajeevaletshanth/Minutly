import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Plus, RotateCcw, Search, Trash2, UserCheck, X } from 'lucide-react';
import type { SessionDTO, TranscriptSegmentDTO } from '../types/session';
import { formatSeconds, resolveSpeakerName } from '../utils/exportSession';

interface TranscriptPaneProps {
  session: SessionDTO;
  segments: TranscriptSegmentDTO[];
  highlightedTimeSec: number | null;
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

const SPEAKER_TEXT_COLORS = [
  'text-[#1D4ED8]',
  'text-[#0F766E]',
  'text-[#B45309]',
  'text-[#6D28D9]',
  'text-[#BE123C]',
];

function getSpeakerColorClass(speakerId: string): string {
  let hash = 0;
  for (let i = 0; i < speakerId.length; i++) {
    hash = (hash * 31 + speakerId.charCodeAt(i)) % SPEAKER_TEXT_COLORS.length;
  }
  return SPEAKER_TEXT_COLORS[Math.abs(hash) % SPEAKER_TEXT_COLORS.length];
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

export const TranscriptPane: React.FC<TranscriptPaneProps> = ({
  session,
  segments,
  highlightedTimeSec,
  onRenameSpeaker,
  onClearSpeakerMap,
  onUpdateSegment,
  onDeleteSegment,
  onClearSegments,
  onAddSegment,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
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

  const segmentRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const uniqueSpeakerIds = useMemo(() => {
    const ids = new Set<string>(Object.keys(session.speakerMap));
    segments.forEach((s) => ids.add(s.speakerId));
    return Array.from(ids);
  }, [segments, session.speakerMap]);

  const mappedSpeakerCount = Object.keys(session.speakerMap || {}).length;

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return segments;
    return segments.filter((seg) => {
      const spk = resolveSpeakerName(seg.speakerId, session.speakerMap).toLowerCase();
      return seg.text.toLowerCase().includes(q) || spk.includes(q);
    });
  }, [segments, searchQuery, session.speakerMap]);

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
        const nextStart =
          segments.length > 0 ? Math.round(segments[segments.length - 1].end + 1) : 0;
        setNewLineTime(formatSeconds(nextStart));
      }
      return next;
    });
  };

  const handleCreateLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLineText.trim()) return;
    const defaultStart =
      segments.length > 0 ? Math.round(segments[segments.length - 1].end + 1) : 0;
    const parsedStart = parseTimestampInput(newLineTime, defaultStart);
    await onAddSegment(
      newLineSpeaker.trim() || 'SPEAKER_00',
      newLineText.trim(),
      parsedStart
    );
    setNewLineText('');
    setAddingLine(false);
  };

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-[24px] flex flex-col min-h-[400px] lg:min-h-[520px] lg:max-h-[760px] shadow-[0_12px_36px_-22px_rgba(15,23,42,0.08)] overflow-hidden">
      {/* Header & Search */}
      <div className="px-4 sm:px-5 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Diarized Transcript</h2>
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
              className="pl-8 pr-3 py-1.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-full text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 w-full sm:w-40"
            />
          </div>
          <button
            type="button"
            onClick={toggleAddLineForm}
            className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Line
          </button>
          {segments.length > 0 && (
            confirmClearTranscript ? (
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
            )
          )}
        </div>
      </div>

      {/* Quick Speaker Mapping Bar */}
      {uniqueSpeakerIds.length > 0 && (
        <div className="px-4 sm:px-5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 text-xs">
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

      {/* Transcript Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9]">
        {filteredSegments.length === 0 ? (
          <div className="h-full min-h-[260px] flex flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-medium text-[#0F172A]">
              {segments.length === 0
                ? 'No transcript segments yet'
                : 'No matching transcript lines'}
            </p>
            <p className="text-xs text-[#475569] mt-1 max-w-sm">
              {segments.length === 0
                ? 'Start a live capture above, upload an audio/video recording, or paste an existing transcript to begin.'
                : 'Clear or adjust your search filter to inspect all transcript segments.'}
            </p>
          </div>
        ) : (
          filteredSegments.map((seg) => {
            const displayName = resolveSpeakerName(seg.speakerId, session.speakerMap);
            const isEditing = editingSegmentId === seg.id;
            const isHighlighted = highlightedId === seg.id;

            return (
              <div
                key={seg.id}
                ref={(el) => {
                  segmentRefs.current[seg.id] = el;
                }}
                className={`px-4 sm:px-5 py-3.5 transition-colors ${
                  isHighlighted ? 'bg-[#1D4ED8]/8' : 'hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="flex items-start gap-3 sm:gap-4">
                  <div className="w-14 sm:w-16 shrink-0 pt-0.5">
                    {isEditing ? (
                      <input
                        type="text"
                        value={segmentTimeDraft}
                        onChange={(e) => setSegmentTimeDraft(e.target.value)}
                        className="w-16 text-xs font-mono tabular-nums border border-[#CBD5E1] rounded px-1.5 py-0.5 bg-white"
                        title="Timestamp (MM:SS or seconds)"
                      />
                    ) : (
                      <span className="text-xs font-mono tabular-nums text-[#64748B]">
                        {formatSeconds(seg.start)}
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openSpeakerPopover(seg.speakerId)}
                        title="Click to assign or rename speaker"
                        className={`text-xs font-semibold hover:underline text-left truncate cursor-pointer ${getSpeakerColorClass(
                          seg.speakerId
                        )}`}
                      >
                        {displayName}
                      </button>

                      <div className="flex items-center gap-2.5 shrink-0">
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
                        onChange={(e) => setSegmentTextDraft(e.target.value)}
                        rows={2}
                        className="w-full text-sm leading-relaxed bg-white border border-[#CBD5E1] rounded-md p-2 text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                      />
                    ) : (
                      <p className="text-sm leading-relaxed text-[#0F172A]">{seg.text}</p>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};

