import type {
  ArtifactType,
  CustomArtifactContent,
  GeneratedArtifactDTO,
  MomArtifactContent,
  SessionDTO,
  TimelineEntry,
  TranscriptSegmentDTO,
  VideoSummaryContent,
} from '../types/session';

export function formatSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function resolveSpeakerName(
  speakerId: string,
  speakerMap: Record<string, string>
): string {
  return speakerMap[speakerId]?.trim() || speakerId;
}

export function buildMarkdownExport(
  session: SessionDTO,
  segments: TranscriptSegmentDTO[],
  artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>
): string {
  const lines: string[] = [];
  lines.push(`# ${session.title}`);
  lines.push('');
  lines.push(
    `Source: ${session.sourceType} | Updated: ${new Date(session.updatedAt).toLocaleString()}`
  );
  if (session.participants.length > 0) {
    lines.push(`Participants: ${session.participants.join(', ')}`);
  }
  lines.push('');

  const mom = artifacts.mom?.content as MomArtifactContent | undefined;
  if (mom) {
    lines.push('## Minutes of Meeting');
    lines.push('');
    lines.push('### Executive Summary');
    lines.push(mom.executiveSummary || '_No summary provided._');
    lines.push('');
    if (mom.keyDiscussionPoints?.length) {
      lines.push('### Key Discussion Points');
      mom.keyDiscussionPoints.forEach((p) => lines.push(`- ${p}`));
      lines.push('');
    }
    if (mom.decisionsMade?.length) {
      lines.push('### Decisions Made');
      mom.decisionsMade.forEach((d) => lines.push(`- ${d}`));
      lines.push('');
    }
    if (mom.actionItems?.length) {
      lines.push('### Action Items');
      lines.push('| Owner | Task | Deadline | Status |');
      lines.push('| --- | --- | --- | --- |');
      mom.actionItems.forEach((a) =>
        lines.push(`| ${a.owner} | ${a.task} | ${a.deadline} | ${a.status || 'open'} |`)
      );
      lines.push('');
    }
    if (mom.openQuestions?.length) {
      lines.push('### Open Questions');
      mom.openQuestions.forEach((q) => lines.push(`- ${q}`));
      lines.push('');
    }
  }

  const timeline = artifacts.timeline?.content as { entries: TimelineEntry[] } | undefined;
  if (timeline?.entries?.length) {
    lines.push('## Chronological Timeline');
    lines.push('');
    timeline.entries.forEach((e) => {
      const spk = e.speaker ? ` (${e.speaker})` : '';
      lines.push(`- **${e.timestampFormatted}** — **${e.topic}**${spk}: ${e.summary}`);
    });
    lines.push('');
  }

  const video = artifacts.videoSummary?.content as VideoSummaryContent | undefined;
  if (video) {
    lines.push('## Video / Media Summary');
    lines.push('');
    lines.push(video.overview || '');
    lines.push('');
    if (video.chapters?.length) {
      lines.push('### Chapters');
      video.chapters.forEach((c) => {
        lines.push(`- **${c.timestampFormatted} — ${c.title}**: ${c.summary}`);
      });
      lines.push('');
    }
    if (video.keyTakeaways?.length) {
      lines.push('### Key Takeaways');
      video.keyTakeaways.forEach((t) => lines.push(`- ${t}`));
      lines.push('');
    }
  }

  const custom = artifacts.custom?.content as CustomArtifactContent | undefined;
  if (custom?.markdown) {
    lines.push('## Custom Notes');
    lines.push('');
    lines.push(custom.markdown);
    lines.push('');
  }

  if (segments.length > 0) {
    lines.push('## Transcript');
    lines.push('');
    segments.forEach((seg) => {
      const spk = resolveSpeakerName(seg.speakerId, session.speakerMap);
      lines.push(`**[${formatSeconds(seg.start)}] ${spk}:** ${seg.text}`);
      lines.push('');
    });
  }

  return lines.join('\n');
}

export function buildPlainTextExport(
  session: SessionDTO,
  segments: TranscriptSegmentDTO[],
  artifacts: Partial<Record<ArtifactType, GeneratedArtifactDTO>>
): string {
  const md = buildMarkdownExport(session, segments, artifacts);
  return md
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\|/g, '  ');
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
