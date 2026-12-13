import { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type {
  ArtifactType,
  CustomArtifactContent,
  MomArtifactContent,
  SessionDTO,
  TimelineEntry,
  TranscriptSegmentDTO,
  VideoSummaryContent,
} from '../../src/types/session.ts';
import {
  extractAudioWithFfmpeg,
  formatTimestamp,
  getTempUploadDir,
  parseManualTranscript,
  safeUnlink,
} from './mediaProcessor.ts';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';

function getGeminiFallbackClient(apiVersion: 'v1' | 'v1beta' = 'v1'): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function transcribeWithGeminiFallback(
  audioBase64: string,
  audioFormat: string,
  sessionId: string,
  timeOffsetSec = 0
): Promise<TranscriptSegmentDTO[]> {
  const ai = getGeminiFallbackClient('v1beta');
  if (!ai) {
    throw new Error(
      'OpenRouter STT requires at least $0.50 credit balance for audio, and no GEMINI_API_KEY fallback is configured.'
    );
  }
  const mimeType = audioFormat === 'wav' ? 'audio/wav' : `audio/${audioFormat}`;
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: audioBase64,
          },
        },
        {
          text: 'Transcribe this audio verbatim. Format each utterance on its own line with timestamp and speaker label like "[00:05] SPEAKER_00: ...". Use SPEAKER_00, SPEAKER_01, etc. for distinct speakers. If silent or no speech is detected, return an empty string.',
        },
      ],
    },
  });

  const text = (response.text || '').trim();
  if (!text) return [];

  const { segments } = parseManualTranscript(text, sessionId, 'txt');
  return segments.map((seg, idx) => ({
    ...seg,
    start: Number((seg.start + timeOffsetSec).toFixed(2)),
    end: Number((seg.end + timeOffsetSec).toFixed(2)),
    orderIndex: idx,
  }));
}

export function isOpenRouterConfigured(): boolean {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return Boolean(key && key !== 'MY_OPENROUTER_API_KEY');
}

export function getOpenRouterSttModel(): string {
  return process.env.OPENROUTER_STT_MODEL?.trim() || 'fish-audio/transcribe-2-pro:free';
}

export function getOpenRouterLlmModel(): string {
  return process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free';
}

function getOpenRouterHeaders(): Record<string, string> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_OPENROUTER_API_KEY') {
    throw new Error(
      'OPENROUTER_API_KEY is not configured. Add it to your server environment variables.'
    );
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
    'X-OpenRouter-Title': 'Minutly',
  };
}

function inferInputAudioFormat(filename: string, mimeType?: string): string {
  const ext = path.extname(filename).toLowerCase().replace('.', '');
  if (['wav', 'mp3', 'm4a', 'ogg', 'flac', 'webm'].includes(ext)) {
    return ext;
  }
  if (mimeType?.includes('wav')) return 'wav';
  if (mimeType?.includes('mp3') || mimeType?.includes('mpeg')) return 'mp3';
  if (mimeType?.includes('ogg')) return 'ogg';
  return 'webm';
}

export async function transcribeAudioBufferWithOpenRouter(
  audioBase64: string,
  audioFormat: string,
  sessionId: string,
  timeOffsetSec = 0
): Promise<{ segments: TranscriptSegmentDTO[]; engineUsed: string }> {
  if (!isOpenRouterConfigured()) {
    const segments = await transcribeWithGeminiFallback(
      audioBase64,
      audioFormat,
      sessionId,
      timeOffsetSec
    );
    return { segments, engineUsed: 'gemini-3.5-transcribe (fallback)' };
  }

  const model = getOpenRouterSttModel();
  const res = await fetch(OPENROUTER_STT_URL, {
    method: 'POST',
    headers: getOpenRouterHeaders(),
    body: JSON.stringify({
      model,
      input_audio: {
        data: audioBase64,
        format: audioFormat,
      },
    }),
  });

  if (res.status === 402) {
    const geminiAi = getGeminiFallbackClient();
    if (geminiAi) {
      const segments = await transcribeWithGeminiFallback(
        audioBase64,
        audioFormat,
        sessionId,
        timeOffsetSec
      );
      return {
        segments,
        engineUsed: 'gemini-3.5-transcribe (fallback after OpenRouter 402)',
      };
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenRouter STT error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as any;

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    const segments = data.segments
      .filter((seg: any) => seg && typeof seg.text === 'string' && seg.text.trim())
      .map((seg: any, idx: number) => ({
        id: uuidv4(),
        sessionId,
        speakerId: seg.speaker || seg.speakerId || `SPEAKER_0${idx % 2}`,
        start: Number(((Number(seg.start) || 0) + timeOffsetSec).toFixed(2)),
        end: Number(
          ((Number(seg.end) || (Number(seg.start) || 0) + 4) + timeOffsetSec).toFixed(2)
        ),
        text: seg.text.trim(),
        isFinal: true,
        orderIndex: idx,
      }));
    return { segments, engineUsed: `openrouter (${model})` };
  }

  const text = (data.text || '').trim();
  if (!text) return { segments: [], engineUsed: `openrouter (${model})` };

  const { segments } = parseManualTranscript(text, sessionId, 'txt');
  return {
    segments: segments.map((seg, idx) => ({
      ...seg,
      start: Number((seg.start + timeOffsetSec).toFixed(2)),
      end: Number((seg.end + timeOffsetSec).toFixed(2)),
      orderIndex: idx,
    })),
    engineUsed: `openrouter (${model})`,
  };
}

export async function transcribeUploadedMediaWithOpenRouter(
  filePath: string,
  originalFilename: string,
  providedMimeType: string,
  sessionId: string
): Promise<{ engine: string; segments: TranscriptSegmentDTO[] }> {
  const wavPath = `${filePath}.16k.wav`;
  let targetPath = filePath;
  let audioFormat = inferInputAudioFormat(originalFilename, providedMimeType);

  try {
    const extracted = await extractAudioWithFfmpeg(filePath, wavPath);
    if (extracted) {
      targetPath = wavPath;
      audioFormat = 'wav';
    }
  } catch {
    // Fall back to direct audio container if FFmpeg extraction is unavailable
  }

  try {
    const audioBytes = fs.readFileSync(targetPath);
    const { segments, engineUsed } = await transcribeAudioBufferWithOpenRouter(
      audioBytes.toString('base64'),
      audioFormat,
      sessionId,
      0
    );
    return {
      engine: engineUsed,
      segments,
    };
  } finally {
    if (targetPath === wavPath) {
      safeUnlink(wavPath);
    }
  }
}

export interface LiveOpenRouterSession {
  sendChunk: (chunk: Buffer, mimeType: string) => void;
  close: () => void;
}

export function createLiveOpenRouterSession(
  sessionId: string,
  onSegment: (segment: TranscriptSegmentDTO) => void,
  onError: (message: string) => void,
  onEngineResolved: (engine: string) => void
): LiveOpenRouterSession {
  let lastEngine = `openrouter (${getOpenRouterSttModel()})`;
  onEngineResolved(lastEngine);
  let elapsedSec = 0;
  let orderCounter = 0;
  let chain = Promise.resolve();

  return {
    sendChunk: (chunk: Buffer, mimeType: string) => {
      if (!chunk || chunk.length < 1500) return;
      const sliceOffset = elapsedSec;
      elapsedSec += 5;

      chain = chain.then(async () => {
        const tmpId = uuidv4();
        const rawPath = path.join(getTempUploadDir(), `live_${tmpId}.webm`);
        const wavPath = path.join(getTempUploadDir(), `live_${tmpId}.wav`);

        try {
          fs.writeFileSync(rawPath, chunk);
          let targetPath = rawPath;
          let format = mimeType.includes('wav') ? 'wav' : 'webm';

          try {
            const extracted = await extractAudioWithFfmpeg(rawPath, wavPath);
            if (extracted) {
              targetPath = wavPath;
              format = 'wav';
            }
          } catch {
            // keep webm if ffmpeg conversion fails on a partial frame
          }

          const bytes = fs.readFileSync(targetPath);
          const { segments, engineUsed } = await transcribeAudioBufferWithOpenRouter(
            bytes.toString('base64'),
            format,
            sessionId,
            sliceOffset
          );

          if (engineUsed !== lastEngine) {
            lastEngine = engineUsed;
            onEngineResolved(engineUsed);
          }

          for (const seg of segments) {
            onSegment({
              ...seg,
              orderIndex: orderCounter++,
            });
          }
        } catch (err) {
          onError((err as Error).message);
        } finally {
          safeUnlink(rawPath);
          safeUnlink(wavPath);
        }
      });
    },
    close: () => {
      // in-flight chunk promises settle cleanly
    },
  };
}

async function callOpenRouterChat(
  systemPrompt: string,
  userPrompt: string,
  expectJson: boolean
): Promise<string> {
  if (!isOpenRouterConfigured()) {
    const ai = getGeminiFallbackClient();
    if (!ai) {
      throw new Error('OPENROUTER_API_KEY is not configured in server environment variables.');
    }
    const resp = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
      },
    });
    return (resp.text || '').trim();
  }

  const model = getOpenRouterLlmModel();
  const makeRequest = async (withJsonFormat: boolean) => {
    const body: Record<string, unknown> = {
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
    if (withJsonFormat) {
      body.response_format = { type: 'json_object' };
    }
    return fetch(OPENROUTER_CHAT_URL, {
      method: 'POST',
      headers: getOpenRouterHeaders(),
      body: JSON.stringify(body),
    });
  };

  let res = await makeRequest(expectJson);
  if (res.status === 400 && expectJson) {
    res = await makeRequest(false);
  }

  if (res.status === 402) {
    const ai = getGeminiFallbackClient();
    if (ai) {
      const resp = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userPrompt,
        config: {
          systemInstruction: systemPrompt,
          ...(expectJson ? { responseMimeType: 'application/json' } : {}),
        },
      });
      return (resp.text || '').trim();
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenRouter API error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as any;
  return (data.choices?.[0]?.message?.content || '').trim();
}

function extractJsonBlock(raw: string): any {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

export function buildGroundedTranscriptText(
  segments: TranscriptSegmentDTO[],
  speakerMap: Record<string, string>
): string {
  return segments
    .map((seg) => {
      const displaySpeaker = speakerMap[seg.speakerId] || seg.speakerId;
      return `[${formatTimestamp(seg.start)}] ${displaySpeaker}: ${seg.text}`;
    })
    .join('\n');
}

export async function generateArtifactContent(
  session: SessionDTO,
  segments: TranscriptSegmentDTO[],
  type: ArtifactType,
  customPromptOverride?: string,
  customPresetOverride?: string
): Promise<
  | MomArtifactContent
  | { entries: TimelineEntry[] }
  | VideoSummaryContent
  | CustomArtifactContent
> {
  const transcriptText = buildGroundedTranscriptText(segments, session.speakerMap);
  if (!transcriptText.trim()) {
    throw new Error('Cannot generate artifacts from an empty transcript.');
  }

  const participantsList = Array.from(
    new Set([...session.participants, ...Object.values(session.speakerMap)].filter(Boolean))
  ).join(', ');

  const groundingContext = `Session Title: ${session.title}
Participants: ${participantsList || 'Unlabeled speakers'}

Transcript:
${transcriptText}`;

  if (type === 'mom') {
    const systemPrompt =
      'You are an executive technical scribe. Extract strictly grounded Minutes of Meeting from the transcript. Never invent facts, owners, or deadlines not stated or clearly implied in the transcript. Use "Unassigned" or "TBD" when not mentioned.';
    const raw = await callOpenRouterChat(
      systemPrompt,
      `Return ONLY valid JSON with keys: executiveSummary (string), keyDiscussionPoints (string[]), decisionsMade (string[]), actionItems ({owner, task, deadline}[]), openQuestions (string[]).\n\n${groundingContext}`,
      true
    );
    const parsed = extractJsonBlock(raw);
    return {
      executiveSummary: parsed.executiveSummary || '',
      keyDiscussionPoints: parsed.keyDiscussionPoints || [],
      decisionsMade: parsed.decisionsMade || [],
      actionItems: (parsed.actionItems || []).map((item: any) => ({
        id: uuidv4(),
        owner: item.owner || 'Unassigned',
        task: item.task || '',
        deadline: item.deadline || 'TBD',
        status: 'open',
      })),
      openQuestions: parsed.openQuestions || [],
    };
  }

  if (type === 'timeline') {
    const systemPrompt =
      'You build chronological topic timelines strictly grounded in the timestamps present in the transcript. Every timestampSec must match or closely align with a real segment start time in seconds.';
    const raw = await callOpenRouterChat(
      systemPrompt,
      `Return ONLY valid JSON with key "entries": array of { timestampSec (number), timestampFormatted (string MM:SS), topic (string), summary (string), speaker (string) }.\n\n${groundingContext}`,
      true
    );
    const parsed = extractJsonBlock(raw);
    return {
      entries: (parsed.entries || []).map((e: any) => ({
        id: uuidv4(),
        timestampSec: Number(e.timestampSec) || 0,
        timestampFormatted:
          e.timestampFormatted || formatTimestamp(Number(e.timestampSec) || 0),
        topic: e.topic || 'Topic Milestone',
        summary: e.summary || '',
        speaker: e.speaker || '',
      })),
    };
  }

  if (type === 'videoSummary') {
    const systemPrompt =
      'You summarize recorded videos, lectures, and media briefings into a clear structured overview, chapter breakdown with timestamps, and key takeaways grounded in the transcript.';
    const raw = await callOpenRouterChat(
      systemPrompt,
      `Return ONLY valid JSON with keys: overview (string), chapters ({timestampSec, timestampFormatted, title, summary}[]), keyTakeaways (string[]).\n\n${groundingContext}`,
      true
    );
    const parsed = extractJsonBlock(raw);
    return {
      overview: parsed.overview || '',
      chapters: (parsed.chapters || []).map((c: any) => ({
        id: uuidv4(),
        timestampSec: Number(c.timestampSec) || 0,
        timestampFormatted:
          c.timestampFormatted || formatTimestamp(Number(c.timestampSec) || 0),
        title: c.title || 'Chapter',
        summary: c.summary || '',
      })),
      keyTakeaways: parsed.keyTakeaways || [],
    };
  }

  const preset = customPresetOverride || session.customPreset || 'executive-brief';
  const promptText =
    customPromptOverride ||
    session.customPrompt ||
    'Synthesize a concise, well-structured Markdown briefing highlighting risks, follow-ups, and key insights.';

  const markdown = await callOpenRouterChat(
    'You produce crisp, well-structured Markdown notes grounded strictly in the provided transcript.',
    `Preset: ${preset}\nInstructions: ${promptText}\n\n${groundingContext}`,
    false
  );
  return {
    preset,
    prompt: promptText,
    markdown,
  };
}
