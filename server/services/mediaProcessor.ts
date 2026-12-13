import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { v4 as uuidv4 } from 'uuid';
import type { TranscriptSegmentDTO } from '../../src/types/session.ts';

const execFileAsync = promisify(execFile);

let cachedFfmpegAvailable: boolean | null = null;

export async function checkFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 2500 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

export async function extractAudioWithFfmpeg(
  inputPath: string,
  outputWavPath: string
): Promise<boolean> {
  const hasFfmpeg = await checkFfmpegAvailable();
  if (!hasFfmpeg) return false;
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    inputPath,
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    outputWavPath,
  ]);
  return fs.existsSync(outputWavPath);
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function parseTimestampToSeconds(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] || 0;
}

export function parseManualTranscript(
  rawText: string,
  sessionId: string,
  formatHint?: string
): { segments: TranscriptSegmentDTO[]; detectedSpeakers: Record<string, string> } {
  const trimmed = rawText.trim();
  if (!trimmed) return { segments: [], detectedSpeakers: {} };

  const detectedSpeakers: Record<string, string> = {};
  const speakerNameToId = new Map<string, string>();
  const getSpeakerId = (label?: string): string => {
    const clean = (label || '').trim();
    if (!clean) return 'SPEAKER_00';
    if (/^SPEAKER_\d+$/i.test(clean)) return clean.toUpperCase();
    if (!speakerNameToId.has(clean)) {
      const id = `SPEAKER_0${speakerNameToId.size}`;
      speakerNameToId.set(clean, id);
      detectedSpeakers[id] = clean;
    }
    return speakerNameToId.get(clean)!;
  };

  // 1. JSON format
  if (formatHint === 'json' || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : parsed.segments || [];
      if (Array.isArray(list) && list.length > 0) {
        const segments: TranscriptSegmentDTO[] = list
          .filter((item: any) => item && typeof item.text === 'string' && item.text.trim())
          .map((item: any, idx: number) => ({
            id: uuidv4(),
            sessionId,
            speakerId: getSpeakerId(item.speaker || item.speakerId),
            start: typeof item.start === 'number' ? item.start : idx * 10,
            end: typeof item.end === 'number' ? item.end : idx * 10 + 8,
            text: item.text.trim(),
            isFinal: true,
            orderIndex: idx,
          }));
        return { segments, detectedSpeakers };
      }
    } catch {
      // Fall through to text parsers
    }
  }

  // 2. SRT / VTT cue blocks
  if (
    formatHint === 'srt' ||
    formatHint === 'vtt' ||
    trimmed.startsWith('WEBVTT') ||
    /\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(trimmed) ||
    /\d{2}:\d{2}\.\d{3}\s+-->\s+\d{2}:\d{2}\.\d{3}/.test(trimmed)
  ) {
    const blocks = trimmed.replace(/^WEBVTT.*?\n+/i, '').split(/\n\s*\n/);
    const segments: TranscriptSegmentDTO[] = [];
    for (const block of blocks) {
      const lines = block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const arrowIdx = lines.findIndex((l) => l.includes('-->'));
      if (arrowIdx === -1) continue;
      const [startRaw, endRaw] = lines[arrowIdx].split('-->').map((s) => s.trim().split(' ')[0]);
      const body = lines.slice(arrowIdx + 1).join(' ');
      if (!body) continue;

      let speakerLabel = '';
      let text = body;
      const voiceTagMatch = body.match(/^<v\s+([^>]+)>(.+)$/i);
      const colonMatch = body.match(/^([A-Za-z0-9_ .-]{1,32}):\s+(.+)$/);
      if (voiceTagMatch) {
        speakerLabel = voiceTagMatch[1];
        text = voiceTagMatch[2].replace(/<\/v>/gi, '').trim();
      } else if (colonMatch) {
        speakerLabel = colonMatch[1];
        text = colonMatch[2].trim();
      }

      segments.push({
        id: uuidv4(),
        sessionId,
        speakerId: getSpeakerId(speakerLabel),
        start: parseTimestampToSeconds(startRaw),
        end: parseTimestampToSeconds(endRaw),
        text,
        isFinal: true,
        orderIndex: segments.length,
      });
    }
    if (segments.length > 0) {
      return { segments, detectedSpeakers };
    }
  }

  // 3. Plain text lines with optional [00:12] Speaker: Text
  const lines = trimmed
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const segments: TranscriptSegmentDTO[] = [];
  let cursor = 0;

  for (const line of lines) {
    let start = cursor;
    let rest = line;
    const tsMatch = line.match(/^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.+)$/);
    if (tsMatch) {
      start = parseTimestampToSeconds(tsMatch[1]);
      rest = tsMatch[2];
    }

    let speakerLabel = '';
    let text = rest;
    const spkMatch = rest.match(/^([A-Za-z0-9_ .-]{1,32}):\s+(.+)$/);
    if (spkMatch) {
      speakerLabel = spkMatch[1];
      text = spkMatch[2];
    }

    const estDuration = Math.max(4, Math.min(25, Math.ceil(text.split(/\s+/).length * 0.45)));
    const end = start + estDuration;
    cursor = end + 1;

    segments.push({
      id: uuidv4(),
      sessionId,
      speakerId: getSpeakerId(speakerLabel),
      start,
      end,
      text: text.trim(),
      isFinal: true,
      orderIndex: segments.length,
    });
  }

  return { segments, detectedSpeakers };
}

export function safeUnlink(filePath?: string): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup errors
  }
}

export function getTempUploadDir(): string {
  const dir = path.resolve(process.cwd(), 'data', 'uploads');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function inferAudioMimeType(filename: string, providedMime?: string): string {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.mp3': 'audio/mp3',
    '.wav': 'audio/wav',
    '.webm': 'audio/webm',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.ogg': 'audio/ogg',
  };
  return map[ext] || providedMime || 'audio/webm';
}
