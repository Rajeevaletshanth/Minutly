import fs from 'fs';
import path from 'path';
import mammoth from 'mammoth';
import readXlsxFile from 'read-excel-file/node';
import { extractText } from 'unpdf';
import type { TemplateSourceFormat } from '../../src/types/session.ts';

export interface ParsedTemplateDocument {
  sourceFormat: TemplateSourceFormat;
  extractedText: string;
  suggestedName: string;
}

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.xlsx',
  '.xlsm',
  '.xls',
  '.csv',
  '.tsv',
  '.txt',
  '.md',
]);

export function isSupportedTemplateFile(filename: string): boolean {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

function cleanSuggestedName(filename: string): string {
  const base = path.basename(filename || 'Custom Template', path.extname(filename || ''));
  return base
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Uploaded Template';
}

function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    if (typeof obj.text === 'string') return obj.text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((r: any) => r?.text || '')
        .join('')
        .replace(/\|/g, '\\|')
        .replace(/\s+/g, ' ')
        .trim();
    }
    if (obj.result !== undefined) return String(obj.result).replace(/\|/g, '\\|').trim();
  }
  return String(value).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function formatRowsAsMarkdown(sheetName: string, rows: string[][]): string {
  const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.length > 0));
  if (nonEmptyRows.length === 0) return '';

  const maxCols = Math.min(
    14,
    Math.max(...nonEmptyRows.map((r) => r.length))
  );
  if (maxCols === 0) return '';

  const normalized = nonEmptyRows.slice(0, 80).map((r) => {
    const padded = Array.from({ length: maxCols }, (_, i) => r[i] || '');
    return `| ${padded.join(' | ')} |`;
  });

  const header = normalized[0];
  const divider = `| ${Array.from({ length: maxCols }, () => '---').join(' | ')} |`;
  const body = normalized.slice(1);

  return [`### Sheet: ${sheetName}`, header, divider, ...body].join('\n');
}

function parseDelimitedText(raw: string, delimiter: string): string[][] {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return lines.slice(0, 80).map((line) => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  });
}

function stripXmlTags(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h[1-6]|row)>/gi, '\n')
    .replace(/<\/(td|th|cell)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function parseTemplateDocumentFile(
  filePath: string,
  originalFilename: string
): Promise<ParsedTemplateDocument> {
  const ext = path.extname(originalFilename || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      'Unsupported template file format. Upload a PDF, Word (.docx/.doc), Excel (.xlsx/.xls/.csv), or Text (.txt/.md) file.'
    );
  }

  const buffer = fs.readFileSync(filePath);
  const suggestedName = cleanSuggestedName(originalFilename);

  if (ext === '.txt' || ext === '.md') {
    const text = buffer.toString('utf-8').replace(/\r\n/g, '\n').trim();
    if (!text) throw new Error('The uploaded text template file is empty.');
    return {
      sourceFormat: 'txt',
      extractedText: text.slice(0, 35000),
      suggestedName,
    };
  }

  if (ext === '.pdf') {
    const { text } = await extractText(new Uint8Array(buffer), { mergePages: true });
    const cleaned = String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!cleaned) {
      throw new Error(
        'Could not extract selectable text from this PDF. Please upload a text-based PDF or Word/TXT template.'
      );
    }
    return {
      sourceFormat: 'pdf',
      extractedText: cleaned.slice(0, 35000),
      suggestedName,
    };
  }

  if (ext === '.docx' || ext === '.doc') {
    // Check if ZIP-based DOCX (PK header) or XML/text-based DOC
    const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
    if (isZip || ext === '.docx') {
      try {
        const res = await mammoth.extractRawText({ buffer });
        const cleaned = (res.value || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cleaned) {
          return {
            sourceFormat: 'docx',
            extractedText: cleaned.slice(0, 35000),
            suggestedName,
          };
        }
      } catch (err) {
        if (ext === '.docx') {
          throw new Error(`Could not parse Word document: ${(err as Error).message}`);
        }
      }
    }

    // Legacy .doc fallback: handle XML/HTML/RTF-saved .doc or extract readable Unicode/ASCII strings
    const utf8Preview = buffer.toString('utf-8');
    if (utf8Preview.includes('<html') || utf8Preview.includes('<?xml')) {
      const stripped = stripXmlTags(utf8Preview);
      if (stripped.length > 10) {
        return {
          sourceFormat: 'docx',
          extractedText: stripped.slice(0, 35000),
          suggestedName,
        };
      }
    }

    throw new Error(
      'Legacy binary .doc files cannot be reliably parsed. Please save or export the Word file as .docx or .pdf and upload again.'
    );
  }

  if (ext === '.csv' || ext === '.tsv') {
    const raw = buffer.toString('utf-8');
    const delimiter = ext === '.tsv' ? '\t' : ',';
    const rows = parseDelimitedText(raw, delimiter);
    const md = formatRowsAsMarkdown(suggestedName, rows);
    if (!md) throw new Error('The uploaded CSV/TSV template has no readable rows.');
    return {
      sourceFormat: 'xlsx',
      extractedText: md.slice(0, 35000),
      suggestedName,
    };
  }

  // .xlsx, .xlsm, .xls
  const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (isZip || ext === '.xlsx' || ext === '.xlsm') {
    const sheets = await readXlsxFile(buffer);
    const sheetSections: string[] = [];
    for (const s of sheets) {
      const rows: string[][] = [];
      for (const row of s.data) {
        const cells = row.map(escapeMarkdownCell);
        if (cells.some((c) => c.length > 0)) {
          rows.push(cells);
        }
      }
      const md = formatRowsAsMarkdown(s.sheet || 'Sheet', rows);
      if (md) sheetSections.push(md);
    }
    const combined = sheetSections.join('\n\n').trim();
    if (!combined) {
      throw new Error('The uploaded Excel workbook contains no readable cells or headers.');
    }
    return {
      sourceFormat: 'xlsx',
      extractedText: combined.slice(0, 35000),
      suggestedName,
    };
  }

  // Legacy .xls (often HTML/XML SpreadsheetML in exports)
  const rawXls = buffer.toString('utf-8');
  if (rawXls.includes('<html') || rawXls.includes('<?xml') || rawXls.includes('<Workbook')) {
    const stripped = stripXmlTags(rawXls);
    if (stripped.length > 10) {
      return {
        sourceFormat: 'xlsx',
        extractedText: stripped.slice(0, 35000),
        suggestedName,
      };
    }
  }

  throw new Error(
    'Legacy binary .xls workbooks cannot be parsed directly. Please save as .xlsx or .csv and upload again.'
  );
}
