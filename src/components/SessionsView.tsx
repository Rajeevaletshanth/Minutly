import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { InputSourceType, SessionDTO } from '../types/session';

interface SessionsViewProps {
  sessions: SessionDTO[];
  activeSessionId?: string;
  onOpenSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
}

export const SessionsView: React.FC<SessionsViewProps> = ({
  sessions,
  activeSessionId,
  onOpenSession,
  onCreateSession,
  onRenameSession,
  onDeleteSession,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | InputSourceType>('all');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (sourceFilter !== 'all' && s.sourceType !== sourceFilter) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.participants.some((p) => p.toLowerCase().includes(q)) ||
        (s.notes || '').toLowerCase().includes(q)
      );
    });
  }, [sessions, query, sourceFilter]);

  const startRename = (e: React.MouseEvent, s: SessionDTO) => {
    e.stopPropagation();
    setRenamingId(s.id);
    setRenameDraft(s.title);
  };

  const commitRename = async (e: React.FormEvent | React.MouseEvent, sessionId: string) => {
    e.stopPropagation();
    e.preventDefault();
    const clean = renameDraft.trim();
    if (clean) {
      await onRenameSession(sessionId, clean);
    }
    setRenamingId(null);
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6 sm:space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#475569] flex items-center gap-2">
            <span className="font-mono text-[#1D4ED8]">01</span>
            <span aria-hidden="true">·</span>
            <span>Session Library</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A]">
            Sessions
          </h1>
          <p className="text-sm text-[#475569]">
            Manage recorded calls, uploaded media transcripts, and saved meeting notes
          </p>
        </div>

        <button
          type="button"
          onClick={onCreateSession}
          className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] shadow-sm transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          New Session
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid grid-cols-4 sm:inline-flex items-center gap-1 p-1 bg-white border border-[#E2E8F0] rounded-full w-full sm:w-auto">
          {(['all', 'live', 'upload', 'manual'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setSourceFilter(tab)}
              className={`px-2.5 sm:px-3.5 py-1.5 text-[11px] sm:text-xs font-medium rounded-full capitalize transition-colors text-center cursor-pointer ${
                sourceFilter === tab
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-auto">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions or participants..."
            className="pl-9 pr-4 py-2 text-xs bg-white border border-[#E2E8F0] rounded-full text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 w-full sm:w-64"
          />
        </div>
      </div>

      {/* Sessions List Card */}
      <div className="bg-white border border-[#E2E8F0] rounded-[24px] overflow-hidden shadow-[0_16px_44px_-24px_rgba(15,23,42,0.08)]">
        {filtered.length === 0 ? (
          <div className="p-10 sm:p-14 text-center space-y-3">
            <div className="text-base font-semibold text-[#0F172A]">
              {sessions.length === 0 ? 'No sessions yet' : 'No matching sessions'}
            </div>
            <p className="text-xs text-[#475569] max-w-md mx-auto leading-relaxed">
              {sessions.length === 0
                ? 'Start a new session to capture live audio, upload a lecture or meeting recording, or import an existing transcript.'
                : 'Try clearing your search or switching the source filter.'}
            </p>
            {sessions.length === 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onCreateSession}
                  className="px-5 py-2.5 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors cursor-pointer"
                >
                  Start First Session
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {filtered.map((s) => {
              const isCurrent = s.id === activeSessionId;
              const isRenaming = renamingId === s.id;
              return (
                <div
                  key={s.id}
                  onClick={() => !isRenaming && onOpenSession(s.id)}
                  className={`px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 cursor-pointer transition-colors ${
                    isCurrent ? 'bg-[#EFF6FF]/55' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    {isRenaming ? (
                      <form
                        onSubmit={(e) => commitRename(e, s.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center gap-1.5 max-w-md"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          className="flex-1 min-w-0 text-sm font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg px-2.5 py-1 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                        />
                        <button
                          type="submit"
                          aria-label="Save session name"
                          className="p-1.5 bg-[#0F172A] text-white rounded-lg hover:bg-[#1E293B] cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel rename"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamingId(null);
                          }}
                          className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-lg cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    ) : (
                      <div className="text-sm font-semibold text-[#0F172A] truncate">
                        {s.title}
                      </div>
                    )}
                    <div className="text-xs text-[#64748B] flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="capitalize">{s.sourceType}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Updated {new Date(s.updatedAt).toLocaleString()}
                      </span>
                      {s.participants.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate max-w-[260px]">
                            {s.participants.join(', ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={(e) => startRename(e, s)}
                      aria-label={`Rename ${s.title}`}
                      className="px-3 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] rounded-full hover:bg-[#F1F5F9] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                      Rename
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSession(s.id);
                      }}
                      className="px-3.5 py-1.5 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F1F5F9] inline-flex items-center gap-1 cursor-pointer"
                    >
                      Open
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${s.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSession(s.id);
                      }}
                      className="p-2 text-[#94A3B8] hover:text-[#DC2626] rounded-full cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

