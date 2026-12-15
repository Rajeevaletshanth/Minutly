import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type {
  ArtifactType,
  CustomArtifactContent,
  MomArtifactContent,
  SessionDTO,
  TemplateFilledField,
  TemplateSourceFormat,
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
import type { ExtractedStyledTemplate } from './styledTemplateEngine.ts';

const GROQ_STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

type LlmTaskTier = 'summary' | 'complex';

export function isGroqConfigured(): boolean {
  const key = process.env.GROQ_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GROQ_API_KEY');
}

export function getGroqSttModel(): string {
  return process.env.GROQ_STT_MODEL?.trim() || 'whisper-large-v3-turbo';
}

export function getSummaryLlmModel(): string {
  return (process.env.GROQ_SUMMARY_MODEL?.trim() || 'openai/gpt-oss-20b').replace(/:free$/i, '');
}

export function getComplexLlmModel(): string {
  return (process.env.GROQ_COMPLEX_MODEL?.trim() || 'openai/gpt-oss-120b').replace(/:free$/i, '');
}

function getGroqApiKey(): string {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GROQ_API_KEY') {
    throw new Error('GROQ_API_KEY is not configured. Add it to your environment variables.');
  }
  return apiKey;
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

function formatToMimeType(audioFormat: string): string {
  switch (audioFormat) {
    case 'wav':
      return 'audio/wav';
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'flac':
      return 'audio/flac';
    default:
      return 'audio/webm';
  }
}

async function requestGroqTranscription(
  audioBuffer: Buffer,
  audioFormat: string,
  model: string,
  groqKey: string,
  promptHint?: string
): Promise<Response> {
  const mimeType = formatToMimeType(audioFormat);
  const filename = `audio.${audioFormat || 'wav'}`;
  const formData = new FormData();
  formData.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), filename);
  formData.append('model', model);
  formData.append('response_format', 'verbose_json');
  formData.append('timestamp_granularities[]', 'segment');
  formData.append('temperature', '0');
  if (promptHint && promptHint.trim()) {
    formData.append('prompt', promptHint.trim().slice(-220));
  }
  return fetch(GROQ_STT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqKey}`,
    },
    body: formData,
  });
}

export async function transcribeAudioBufferWithGroq(
  audioBuffer: Buffer,
  audioFormat: string,
  sessionId: string,
  timeOffsetSec = 0,
  options?: { promptHint?: string; assignSequentialSpeakers?: boolean }
): Promise<{ segments: TranscriptSegmentDTO[]; engineUsed: string; hadExplicitSpeakers: boolean }> {
  let activeModel = getGroqSttModel();
  const groqKey = getGroqApiKey();

  let res = await requestGroqTranscription(
    audioBuffer,
    audioFormat,
    activeModel,
    groqKey,
    options?.promptHint
  );

  // Brief retry or sibling Whisper Large rotation on rate limit
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers.get('retry-after') || '0');
    if (retryAfterSec > 0 && retryAfterSec <= 3) {
      await new Promise((r) => setTimeout(r, retryAfterSec * 1000));
      res = await requestGroqTranscription(
        audioBuffer,
        audioFormat,
        activeModel,
        groqKey,
        options?.promptHint
      );
    }
    if (res.status === 429) {
      const siblingModel =
        activeModel === 'whisper-large-v3-turbo' ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
      const siblingRes = await requestGroqTranscription(
        audioBuffer,
        audioFormat,
        siblingModel,
        groqKey,
        options?.promptHint
      );
      if (siblingRes.ok) {
        activeModel = siblingModel;
        res = siblingRes;
      }
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq Whisper STT error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as any;

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    let hasSpeakerTags = false;
    const segments = data.segments
      .filter((seg: any) => seg && typeof seg.text === 'string' && seg.text.trim())
      .map((seg: any, idx: number) => {
        if (seg.speaker || seg.speakerId) hasSpeakerTags = true;
        return {
          id: uuidv4(),
          sessionId,
          speakerId:
            seg.speaker ||
            seg.speakerId ||
            (options?.assignSequentialSpeakers ? 'SPEAKER_00' : `SPEAKER_0${idx % 2}`),
          start: Number(((Number(seg.start) || 0) + timeOffsetSec).toFixed(2)),
          end: Number(
            ((Number(seg.end) || (Number(seg.start) || 0) + 4) + timeOffsetSec).toFixed(2)
          ),
          text: seg.text.trim(),
          isFinal: true,
          orderIndex: idx,
        };
      });
    return {
      segments,
      engineUsed: `groq (${activeModel})`,
      hadExplicitSpeakers: hasSpeakerTags,
    };
  }

  const text = (data.text || '').trim();
  if (!text) {
    return { segments: [], engineUsed: `groq (${activeModel})`, hadExplicitSpeakers: false };
  }

  const { segments } = parseManualTranscript(text, sessionId, 'txt');
  return {
    segments: segments.map((seg, idx) => ({
      ...seg,
      start: Number((seg.start + timeOffsetSec).toFixed(2)),
      end: Number((seg.end + timeOffsetSec).toFixed(2)),
      orderIndex: idx,
    })),
    engineUsed: `groq (${activeModel})`,
    hadExplicitSpeakers: false,
  };
}

export async function transcribeUploadedMediaWithGroq(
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
    const { segments, engineUsed } = await transcribeAudioBufferWithGroq(
      audioBytes,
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

function stripOverlappingPrefix(previousTail: string, incomingText: string): string {
  const prevWords = previousTail
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const nextWords = incomingText
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (prevWords.length === 0 || nextWords.length === 0) return incomingText.trim();

  const normalizeWord = (w: string) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const maxOverlap = Math.min(8, prevWords.length, nextWords.length);

  for (let overlap = maxOverlap; overlap >= 1; overlap--) {
    let matched = true;
    for (let i = 0; i < overlap; i++) {
      const a = normalizeWord(prevWords[prevWords.length - overlap + i]);
      const b = normalizeWord(nextWords[i]);
      if (!a || a !== b) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return nextWords.slice(overlap).join(' ').trim();
    }
  }
  return incomingText.trim();
}

export interface LiveSttSession {
  sendChunk: (
    chunk: Buffer,
    mimeType: string,
    meta?: { startOffsetSec?: number; overlapSec?: number }
  ) => void;
  close: () => Promise<void>;
}

export function createLiveSttSession(
  sessionId: string,
  onSegment: (segment: TranscriptSegmentDTO) => void | Promise<void>,
  onError: (message: string) => void,
  onEngineResolved: (engine: string) => void | Promise<void>,
  onChunkProcessed?: () => void
): LiveSttSession {
  let lastEngine = `groq (${getGroqSttModel()})`;
  void onEngineResolved(lastEngine);
  let fallbackElapsedSec = 0;
  let orderCounter = 0;
  let lastEmittedText = '';
  let lastSegmentEndSec = 0;
  let activeSpeakerIdx = 0;
  let chain = Promise.resolve();

  return {
    sendChunk: (
      chunk: Buffer,
      mimeType: string,
      meta?: { startOffsetSec?: number; overlapSec?: number }
    ) => {
      if (!chunk || chunk.length < 512) return;
      const sliceOffset =
        typeof meta?.startOffsetSec === 'number' && meta.startOffsetSec >= 0
          ? meta.startOffsetSec
          : fallbackElapsedSec;
      const overlapSec = Math.max(0, Number(meta?.overlapSec) || 0);
      fallbackElapsedSec += 6;

      chain = chain
        .then(async () => {
          const isDirectWav =
            mimeType.includes('wav') && chunk.subarray(0, 4).toString('ascii') === 'RIFF';
          const tmpId = uuidv4();
          const rawPath = path.join(getTempUploadDir(), `live_${tmpId}.webm`);
          const wavPath = path.join(getTempUploadDir(), `live_${tmpId}.wav`);

          try {
            let bytes = chunk;
            let format = isDirectWav ? 'wav' : mimeType.includes('wav') ? 'wav' : 'webm';

            if (!isDirectWav) {
              fs.writeFileSync(rawPath, chunk);
              let targetPath = rawPath;
              try {
                const extracted = await extractAudioWithFfmpeg(rawPath, wavPath);
                if (extracted) {
                  targetPath = wavPath;
                  format = 'wav';
                }
              } catch {
                // keep webm if ffmpeg conversion fails on a partial frame
              }
              bytes = fs.readFileSync(targetPath);
            }

            const { segments, engineUsed, hadExplicitSpeakers } =
              await transcribeAudioBufferWithGroq(bytes, format, sessionId, sliceOffset, {
                promptHint: lastEmittedText,
                assignSequentialSpeakers: true,
              });

            if (engineUsed !== lastEngine) {
              lastEngine = engineUsed;
              await onEngineResolved(engineUsed);
            }

            for (let idx = 0; idx < segments.length; idx++) {
              const seg = segments[idx];
              let text = seg.text.trim();
              if (!text) continue;

              if (idx === 0 && overlapSec > 0 && lastEmittedText) {
                text = stripOverlappingPrefix(lastEmittedText, text);
                if (!text) continue;
              }

              let speakerId = seg.speakerId;
              if (!hadExplicitSpeakers) {
                const gapSincePrev = seg.start - lastSegmentEndSec;
                if (orderCounter > 0 && gapSincePrev >= 1.5) {
                  activeSpeakerIdx = (activeSpeakerIdx + 1) % 2;
                }
                speakerId = `SPEAKER_0${activeSpeakerIdx}`;
              }

              lastEmittedText = `${lastEmittedText} ${text}`.trim().slice(-320);
              lastSegmentEndSec = Math.max(lastSegmentEndSec, seg.end);

              await onSegment({
                ...seg,
                speakerId,
                text,
                orderIndex: orderCounter++,
              });
            }
          } catch (err) {
            onError((err as Error).message);
          } finally {
            safeUnlink(rawPath);
            safeUnlink(wavPath);
            onChunkProcessed?.();
          }
        })
        .catch((err) => {
          onError((err as Error).message);
        });
    },
    close: async () => {
      await chain;
    },
  };
}

function getTierModel(tier: LlmTaskTier): string {
  return tier === 'summary' ? getSummaryLlmModel() : getComplexLlmModel();
}

async function callGroqChat(
  model: string,
  systemPrompt: string,
  userPrompt: string,
  expectJson: boolean
): Promise<Response> {
  const groqKey = getGroqApiKey();
  const groqModel = model.replace(/:free$/i, '');
  const body: Record<string, unknown> = {
    model: groqModel,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  };
  if (expectJson) {
    body.response_format = { type: 'json_object' };
  }
  return fetch(GROQ_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${groqKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function callTieredChat(
  tier: LlmTaskTier,
  systemPrompt: string,
  userPrompt: string,
  expectJson: boolean
): Promise<{ text: string; engine: string }> {
  const model = getTierModel(tier);
  let res = await callGroqChat(model, systemPrompt, userPrompt, expectJson);

  if (res.status === 400 && expectJson) {
    res = await callGroqChat(model, systemPrompt, userPrompt, false);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq AI error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as any;
  const content = (data.choices?.[0]?.message?.content || '').trim();
  if (!content) {
    throw new Error(`Groq AI (${model}) returned an empty response.`);
  }
  return {
    text: content,
    engine: `groq (${model})`,
  };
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
  customPresetOverride?: string,
  customTemplateContentOverride?: string,
  customTemplateNameOverride?: string,
  styledTemplate?: {
    templateId: string;
    sourceFormat: TemplateSourceFormat;
    originalFileName?: string;
    extracted: ExtractedStyledTemplate;
  }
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

  // Complex task: Minutes of Meeting structured extraction -> openai/gpt-oss-120b
  if (type === 'mom') {
    const systemPrompt =
      'You are an executive technical scribe. Extract strictly grounded Minutes of Meeting from the transcript. Never invent facts, owners, or deadlines not stated or clearly implied in the transcript. Use "Unassigned" or "TBD" when not mentioned.';
    const { text: raw } = await callTieredChat(
      'complex',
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

  // Complex task: Chronological timestamp grounding -> openai/gpt-oss-120b
  if (type === 'timeline') {
    const systemPrompt =
      'You build chronological topic timelines strictly grounded in the timestamps present in the transcript. Every timestampSec must match or closely align with a real segment start time in seconds.';
    const { text: raw } = await callTieredChat(
      'complex',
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

  // Summarization task: Video / Lecture Summary -> openai/gpt-oss-20b
  if (type === 'videoSummary') {
    const systemPrompt =
      'You summarize recorded videos, lectures, and media briefings into a clear structured overview, chapter breakdown with timestamps, and key takeaways grounded in the transcript.';
    const { text: raw } = await callTieredChat(
      'summary',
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

  // Complex task: Custom instruction briefing / Styled Template Slot Filling -> openai/gpt-oss-120b
  const preset = customPresetOverride || session.customPreset || 'executive-brief';
  const presetLabel = customTemplateNameOverride || preset;
  const promptText =
    customPromptOverride ||
    session.customPrompt ||
    'Synthesize a concise, well-structured Markdown briefing highlighting risks, follow-ups, and key insights.';

  if (styledTemplate && styledTemplate.extracted.slots.length > 0) {
    const editableCandidates = styledTemplate.extracted.slots.slice(0, 95);
    const slotManifest = editableCandidates
      .map(
        (s) =>
          `- slotId: "${s.slotId}" | kind: ${s.kind} | isHeadingOrHeader: ${s.isHeaderOrLabel} | label: "${s.label.replace(/"/g, "'")}" | currentText: "${s.originalText.replace(/\n/g, ' ').replace(/"/g, "'").slice(0, 220)}"`
      )
      .join('\n');

    const tableInfo =
      styledTemplate.extracted.tableSummaries.length > 0
        ? `\nTables in document:\n${styledTemplate.extracted.tableSummaries
            .map(
              (t) =>
                `- Table ${t.tableIndex}: headers [${t.headers.join(' | ')}], existing rows: ${t.rowCount}`
            )
            .join('\n')}`
        : '';

    const systemPrompt =
      'You fill out an existing styled Word, Excel, or PDF template directly inside its structured document slots using facts from the transcript. Preserve static headings and column header labels (do not include slots where isHeadingOrHeader is true unless they contain placeholders like {{...}}, [...], ____, or TBD). Fill every body/placeholder paragraph, key-value data cell, table data cell, or form field accurately from the transcript. If a template table has more items in the transcript than existing data rows, put overflow rows in "tableAppends" keyed by tableIndex (string) with arrays of column strings matching that table’s columns.';

    const userPrompt = `Template: ${presetLabel} (${styledTemplate.sourceFormat.toUpperCase()})
Instructions: ${promptText}
${tableInfo}

Template Slots:
${slotManifest}

Return ONLY valid JSON with keys:
- "replacements": object mapping slotId (string) -> filled text string (plain clean text, no Markdown **bold** syntax inside Word/Excel cells unless appropriate; use newlines cleanly for lists)
- "tableAppends": optional object mapping tableIndex (e.g. "0") -> array of string[] extra rows when transcript items exceed existing template rows
- "markdownSummary": clean Markdown preview summarizing the filled document

${groundingContext}`;

    const { text: raw } = await callTieredChat('complex', systemPrompt, userPrompt, true);
    const parsed = extractJsonBlock(raw);
    const replacementsObj =
      parsed.replacements && typeof parsed.replacements === 'object' ? parsed.replacements : {};
    const slotById = new Map(styledTemplate.extracted.slots.map((s) => [s.slotId, s]));

    const filledFields: TemplateFilledField[] = [];
    for (const [slotId, val] of Object.entries(replacementsObj)) {
      const slotMeta = slotById.get(slotId);
      if (!slotMeta) continue;
      filledFields.push({
        slotId,
        label: slotMeta.label,
        kind: slotMeta.kind,
        value: String(val ?? ''),
        originalText: slotMeta.originalText,
      });
    }

    const tableAppends: Record<string, string[][]> = {};
    if (parsed.tableAppends && typeof parsed.tableAppends === 'object') {
      for (const [tIdx, rows] of Object.entries(parsed.tableAppends)) {
        if (Array.isArray(rows)) {
          tableAppends[tIdx] = rows
            .filter((r) => Array.isArray(r))
            .map((r: any[]) => r.map((cell) => String(cell ?? '')));
        }
      }
    }

    const fallbackMarkdown = filledFields
      .map((f) => `### ${f.label}\n${f.value}`)
      .join('\n\n');

    return {
      preset: presetLabel,
      prompt: promptText,
      markdown: String(parsed.markdownSummary || fallbackMarkdown || '').trim(),
      templateId: styledTemplate.templateId,
      sourceFormat: styledTemplate.sourceFormat,
      originalFileName: styledTemplate.originalFileName,
      hasStyledOutput: true,
      filledFields,
      tableAppends,
    };
  }

  const templateStructure = customTemplateContentOverride?.trim()
    ? `\n\nTarget Template Blueprint (Follow these exact sections, headings, fields, and Markdown table columns):\n${customTemplateContentOverride.trim()}`
    : '';

  const { text: markdown } = await callTieredChat(
    'complex',
    'You produce crisp, well-structured Markdown notes grounded strictly in the provided transcript. When a Target Template Blueprint is supplied, preserve its headings, structure, fields, and table columns faithfully while filling in accurate content from the transcript (use "N/A" or "Not discussed" if a template field was not mentioned).',
    `Preset: ${presetLabel}\nInstructions: ${promptText}${templateStructure}\n\n${groundingContext}`,
    false
  );
  return {
    preset: presetLabel,
    prompt: promptText,
    markdown,
  };
}

export async function answerHeardAudioQuestion(
  filePath: string,
  originalFilename: string,
  providedMimeType: string
): Promise<{ questionText: string; answerMarkdown: string; engine: string }> {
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
    // Use original container if ffmpeg extraction fails on short clip
  }

  try {
    const audioBytes = fs.readFileSync(targetPath);

    // Groq Whisper Large STT -> Fast 1-3 line reply via openai/gpt-oss-20b
    const { segments, engineUsed } = await transcribeAudioBufferWithGroq(
      audioBytes,
      audioFormat,
      'quick-listen',
      0
    );
    const questionText = segments
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join(' ')
      .trim();

    if (!questionText) {
      return { questionText: '', answerMarkdown: '', engine: engineUsed };
    }

    const systemPrompt =
      'You are a fast, crisp real-time answer assistant. Reply directly to the spoken question or statement in 1 to 3 short, presentable sentences (maximum 3 lines). Highlight the most important keywords, concepts, names, or numbers using Markdown **bold**. No filler intro or sign-off.';
    const { text: answerMarkdown, engine: chatEngine } = await callTieredChat(
      'summary',
      systemPrompt,
      `Heard audio:\n"${questionText}"\n\nWrite a concise 1-3 line answer with **bold** important keywords:`,
      false
    );

    return {
      questionText,
      answerMarkdown,
      engine: `${engineUsed} + ${chatEngine}`,
    };
  } finally {
    if (targetPath === wavPath) {
      safeUnlink(wavPath);
    }
  }
}

export async function explainHeardAnswerMore(
  questionText: string,
  shortAnswer: string
): Promise<{ explanationMarkdown: string; engine: string }> {
  const systemPrompt =
    'You provide clear, well-structured deeper explanations when a user asks to explain an answer further. Expand concisely with key context, reasoning, and a practical example or bullet points using **bold** keywords. Avoid fluff.';
  const userPrompt = `Original question / audio heard:
"${questionText}"

Short answer already shown:
${shortAnswer}

Provide a clear, deeper explanation with helpful detail and **bold** key terms:`;

  // Deep explanation uses the complex reasoning model (openai/gpt-oss-120b)
  const { text, engine } = await callTieredChat('complex', systemPrompt, userPrompt, false);
  return {
    explanationMarkdown: text,
    engine,
  };
}

export async function answerTranscriptQuestion(
  questionText: string,
  contextText?: string,
  sessionTitle?: string
): Promise<{ answerMarkdown: string; engine: string }> {
  const systemPrompt =
    'You are a real-time meeting, lecture, and video assistant. Given a spoken question detected in a live transcript and surrounding conversation context, provide a direct, accurate, presentable answer in 2 to 4 concise lines. Highlight the most important keywords, definitions, or action facts in Markdown **bold**. No fluff or filler intro.';
  const contextSection = contextText?.trim()
    ? `\n\nSurrounding transcript context:\n${contextText.trim()}`
    : '';
  const titleSection = sessionTitle?.trim() ? `Session: ${sessionTitle.trim()}\n` : '';
  const userPrompt = `${titleSection}Detected question from transcript:\n"${questionText.trim()}"${contextSection}\n\nProvide a clear, helpful answer with **bold** important keywords:`;

  const { text, engine } = await callTieredChat('summary', systemPrompt, userPrompt, false);
  return {
    answerMarkdown: text,
    engine,
  };
}

export async function buildTemplateFromExtractedText(
  extractedText: string,
  suggestedName: string,
  sourceFormat: string
): Promise<{ name: string; prompt: string; templateContent: string }> {
  const truncated = extractedText.slice(0, 14000).trim();
  const fallbackPrompt = `Synthesize the transcript using the "${suggestedName}" (${sourceFormat.toUpperCase()}) template structure, filling in each heading, field, or table column accurately from the transcript.`;

  try {
    const systemPrompt =
      'You convert uploaded document contents (PDF, Word, Excel, or Text) into a reusable Markdown AI synthesis template. Preserve all section headings, checklists, fields, and Markdown table columns clearly.';
    const userPrompt = `Source file title: "${suggestedName}" (${sourceFormat.toUpperCase()})

Extracted document text:
${truncated}

Return ONLY valid JSON with keys:
- "name": concise 2-5 word preset name for this template
- "prompt": 1-2 sentence AI instruction telling an assistant how to populate this template from a meeting/lecture transcript
- "templateContent": clean reusable Markdown template preserving the document's sections, placeholders, fields, or table columns`;

    const { text: raw } = await callTieredChat('summary', systemPrompt, userPrompt, true);
    const parsed = extractJsonBlock(raw);
    return {
      name: String(parsed.name || suggestedName).trim().slice(0, 120) || suggestedName,
      prompt: String(parsed.prompt || fallbackPrompt).trim().slice(0, 4000) || fallbackPrompt,
      templateContent:
        String(parsed.templateContent || extractedText).trim().slice(0, 35000) || extractedText,
    };
  } catch {
    return {
      name: suggestedName,
      prompt: fallbackPrompt,
      templateContent: extractedText.slice(0, 35000),
    };
  }
}
