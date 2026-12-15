import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import readXlsxFile from 'read-excel-file/node';
import { extractText } from 'unpdf';
import type { TemplateFilledField, TemplateSourceFormat } from '../../src/types/session.ts';

export interface StyledTemplateSlot {
  slotId: string;
  kind: 'paragraph' | 'cell' | 'formField';
  label: string;
  originalText: string;
  isHeaderOrLabel: boolean;
  sheetIndex?: number;
  cellRef?: string;
  tableIndex?: number;
  rowIndex?: number;
  colIndex?: number;
}

export interface ExtractedStyledTemplate {
  slots: StyledTemplateSlot[];
  tableSummaries: Array<{
    tableIndex: number;
    headers: string[];
    rowCount: number;
  }>;
}

interface XmlBlock {
  start: number;
  end: number;
  xml: string;
  tagName: string;
}

function stripIllegalXmlChars(text: string): string {
  // XML 1.0 forbids 0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F, 0xFFFE, 0xFFFF
  return String(text ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '');
}

function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(text: string): string {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Finds immediate balanced tag blocks for any given tag names inside an XML slice.
 */
function findDirectTagBlocks(xml: string, tagNames: string[]): XmlBlock[] {
  const blocks: XmlBlock[] = [];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const openIdx = xml.indexOf('<', i);
    if (openIdx === -1) break;

    if (xml.startsWith('<!--', openIdx)) {
      const endComment = xml.indexOf('-->', openIdx + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    const gtIdx = xml.indexOf('>', openIdx + 1);
    if (gtIdx === -1) break;

    const header = xml.slice(openIdx + 1, gtIdx);
    const trimmed = header.trim();
    if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('?') || trimmed.startsWith('!')) {
      i = gtIdx + 1;
      continue;
    }

    const tagName = trimmed.split(/[\s/]/)[0];
    const isSelfClosing = trimmed.endsWith('/');

    if (!tagNames.includes(tagName)) {
      i = gtIdx + 1;
      continue;
    }

    if (isSelfClosing) {
      blocks.push({
        start: openIdx,
        end: gtIdx + 1,
        xml: xml.slice(openIdx, gtIdx + 1),
        tagName,
      });
      i = gtIdx + 1;
      continue;
    }

    // Scan forward counting nested <tagName> ... </tagName>
    let depth = 1;
    let cursor = gtIdx + 1;
    const openTokenPrefix = `<${tagName}`;
    const closeToken = `</${tagName}>`;

    while (depth > 0 && cursor < len) {
      const nextOpen = xml.indexOf(openTokenPrefix, cursor);
      const nextClose = xml.indexOf(closeToken, cursor);
      if (nextClose === -1) {
        cursor = len;
        break;
      }

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const afterNameChar = xml[nextOpen + openTokenPrefix.length];
        if (
          afterNameChar === '>' ||
          afterNameChar === ' ' ||
          afterNameChar === '\t' ||
          afterNameChar === '\n' ||
          afterNameChar === '\r' ||
          afterNameChar === '/'
        ) {
          const tagEnd = xml.indexOf('>', nextOpen);
          if (tagEnd !== -1) {
            const selfClose = xml.slice(nextOpen, tagEnd).trimEnd().endsWith('/');
            if (!selfClose) depth++;
            cursor = tagEnd + 1;
            continue;
          }
        }
        cursor = nextOpen + openTokenPrefix.length;
      } else {
        depth--;
        cursor = nextClose + closeToken.length;
      }
    }

    blocks.push({
      start: openIdx,
      end: cursor,
      xml: xml.slice(openIdx, cursor),
      tagName,
    });
    i = cursor;
  }

  return blocks;
}

/**
 * Splits a single XML element into { openTag, innerXml, closeTag, isSelfClosing }.
 * Guarantees self-closing open tags (<w:p .../>) are converted cleanly to <w:p ...>
 * when rebuilding with child elements.
 */
function splitOuterElement(elementXml: string, expectedTag: string): {
  openTag: string;
  innerXml: string;
  closeTag: string;
} | null {
  const gtIdx = elementXml.indexOf('>');
  if (gtIdx === -1 || !elementXml.startsWith(`<${expectedTag}`)) return null;
  const rawOpen = elementXml.slice(0, gtIdx + 1);
  if (rawOpen.trimEnd().endsWith('/>')) {
    const cleanOpen = `${rawOpen.slice(0, rawOpen.lastIndexOf('/')).trimEnd()}>`;
    return {
      openTag: cleanOpen,
      innerXml: '',
      closeTag: `</${expectedTag}>`,
    };
  }
  const closeToken = `</${expectedTag}>`;
  const closeIdx = elementXml.lastIndexOf(closeToken);
  if (closeIdx === -1 || closeIdx <= gtIdx) {
    return {
      openTag: rawOpen,
      innerXml: elementXml.slice(gtIdx + 1),
      closeTag: closeToken,
    };
  }
  return {
    openTag: rawOpen,
    innerXml: elementXml.slice(gtIdx + 1, closeIdx),
    closeTag: closeToken,
  };
}

/**
 * Extracts a direct child tag (e.g. w:pPr inside w:p, w:rPr inside w:r, w:tcPr inside w:tc)
 * strictly from the element's inner XML so nested shapes/tables are never misread.
 */
function extractImmediateChildTag(parentXml: string, parentTag: string, childTag: string): string {
  const split = splitOuterElement(parentXml, parentTag);
  if (!split || !split.innerXml) return '';
  const blocks = findDirectTagBlocks(split.innerXml, [childTag]);
  return blocks.length > 0 ? blocks[0].xml : '';
}

function getParagraphText(pXml: string): string {
  const parts: string[] = [];
  const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(pXml)) !== null) {
    if (match[0].startsWith('<w:tab')) {
      parts.push('\t');
    } else if (match[0].startsWith('<w:br')) {
      parts.push('\n');
    } else {
      parts.push(unescapeXml(match[1] || ''));
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function hasNonTextGraphicContent(xml: string): boolean {
  return /<w:drawing\b|<w:pict\b|<mc:AlternateContent\b|<w:object\b/.test(xml);
}

function isHeadingStyleParagraph(pXml: string): boolean {
  const styleMatch = pXml.match(/<w:pStyle\s+w:val="([^"]+)"/i);
  if (!styleMatch) return false;
  return /heading|title|subtitle/i.test(styleMatch[1]);
}

function buildRunsXml(text: string, rPrXml: string): string {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines.length <= 1) {
    return `<w:r>${rPrXml}<w:t xml:space="preserve">${escapeXml(lines[0] || '')}</w:t></w:r>`;
  }
  const runContent = lines
    .map((line, idx) => {
      const tXml = `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`;
      return idx < lines.length - 1 ? `${tXml}<w:br/>` : tXml;
    })
    .join('');
  return `<w:r>${rPrXml}${runContent}</w:r>`;
}

function extractTopLevelBookmarks(innerXml: string): string {
  const bookmarks = findDirectTagBlocks(innerXml, ['w:bookmarkStart', 'w:bookmarkEnd']);
  return bookmarks.map((b) => b.xml).join('');
}

function replaceParagraphTextPreservingStyle(pXml: string, newText: string): string {
  const split = splitOuterElement(pXml, 'w:p');
  if (!split) return pXml;

  const pPrXml = extractImmediateChildTag(pXml, 'w:p', 'w:pPr');
  const bookmarkXml = split.innerXml ? extractTopLevelBookmarks(split.innerXml) : '';

  // Find the first actual <w:r>...</w:r> block (skipping self-closing <w:r/>) to copy its <w:rPr>
  let rPrXml = '';
  if (split.innerXml) {
    const runBlocks = findDirectTagBlocks(split.innerXml, ['w:r']);
    for (const run of runBlocks) {
      const foundRPr = extractImmediateChildTag(run.xml, 'w:r', 'w:rPr');
      if (foundRPr) {
        rPrXml = foundRPr;
        break;
      }
    }
    // If paragraph had no direct run styling, check <w:pPr><w:rPr>...</w:rPr></w:pPr>
    if (!rPrXml && pPrXml) {
      const pPrRPr = extractImmediateChildTag(pPrXml, 'w:pPr', 'w:rPr');
      if (pPrRPr) {
        rPrXml = pPrRPr;
      }
    }
  }

  // Preserve any inline drawing/graphic runs inside the paragraph if present
  let preservedGraphicRuns = '';
  if (split.innerXml && hasNonTextGraphicContent(split.innerXml)) {
    const runBlocks = findDirectTagBlocks(split.innerXml, ['w:r']);
    preservedGraphicRuns = runBlocks
      .filter((r) => hasNonTextGraphicContent(r.xml))
      .map((r) => r.xml)
      .join('');
  }

  const runsXml = buildRunsXml(newText, rPrXml);
  return `${split.openTag}${pPrXml}${bookmarkXml}${preservedGraphicRuns}${runsXml}${split.closeTag}`;
}

function replaceTableCellTextPreservingStyle(tcXml: string, newText: string): string {
  const split = splitOuterElement(tcXml, 'w:tc');
  if (!split) return tcXml;

  const tcPrXml = extractImmediateChildTag(tcXml, 'w:tc', 'w:tcPr');
  const pBlocks = split.innerXml ? findDirectTagBlocks(split.innerXml, ['w:p']) : [];

  if (pBlocks.length === 0) {
    return `${split.openTag}${tcPrXml}<w:p>${buildRunsXml(newText, '')}</w:p>${split.closeTag}`;
  }

  // Keep bookmarks from any extra dropped paragraphs inside this cell so bookmark pairs stay balanced
  const extraBookmarks = pBlocks
    .slice(1)
    .map((p) => {
      const pSplit = splitOuterElement(p.xml, 'w:p');
      return pSplit?.innerXml ? extractTopLevelBookmarks(pSplit.innerXml) : '';
    })
    .join('');

  const updatedFirstP = replaceParagraphTextPreservingStyle(pBlocks[0].xml, newText);
  return `${split.openTag}${tcPrXml}${updatedFirstP}${extraBookmarks}${split.closeTag}`;
}

function stripUnsafeClonedRowAttrs(trXml: string): string {
  // Cloned rows must not duplicate bookmarkStart/bookmarkEnd IDs or inherit vertical merge flags
  return trXml
    .replace(/<w:bookmarkStart\b[^>]*\/>/g, '')
    .replace(/<w:bookmarkEnd\b[^>]*\/>/g, '')
    .replace(/<w:vMerge\b[^>]*\/?>/g, '');
}

function replaceTableRowCells(
  trXml: string,
  rowValues: string[],
  colOffsetMap?: number[]
): string {
  const cleanRowXml = stripUnsafeClonedRowAttrs(trXml);
  const split = splitOuterElement(cleanRowXml, 'w:tr');
  if (!split) return cleanRowXml;
  const tcBlocks = findDirectTagBlocks(cleanRowXml, ['w:tc']);
  if (tcBlocks.length === 0) return cleanRowXml;

  let result = '';
  let cursor = 0;
  tcBlocks.forEach((tc, idx) => {
    result += cleanRowXml.slice(cursor, tc.start);
    const valueIdx = colOffsetMap ? colOffsetMap[idx] : idx;
    const nextVal = valueIdx !== undefined && valueIdx < rowValues.length ? rowValues[valueIdx] : '';
    result += replaceTableCellTextPreservingStyle(tc.xml, nextVal);
    cursor = tc.end;
  });
  result += cleanRowXml.slice(cursor);
  return result;
}

function colIndexToLetters(colIndex1Based: number): string {
  let n = colIndex1Based;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

function hasPlaceholderPattern(text: string): boolean {
  return /\{\{[^}]+\}\}|\[[^\]]{1,120}\]|<[^>]{1,40}>|_{3,}|\bTBD\b|\bN\/A\b/i.test(text);
}

export async function extractStyledTemplateSlots(
  buffer: Buffer,
  sourceFormat: TemplateSourceFormat
): Promise<ExtractedStyledTemplate> {
  if (sourceFormat === 'docx') {
    const zip = await JSZip.loadAsync(buffer);
    const docXml = await zip.file('word/document.xml')?.async('string');
    if (!docXml) return { slots: [], tableSummaries: [] };

    const bodyMatch = docXml.match(/<w:body(?:\s[^>]*)?>([\s\S]*)<\/w:body>/);
    const bodyXml = bodyMatch ? bodyMatch[1] : docXml;
    const topBlocks = findDirectTagBlocks(bodyXml, ['w:p', 'w:tbl']);

    const slots: StyledTemplateSlot[] = [];
    const tableSummaries: ExtractedStyledTemplate['tableSummaries'] = [];
    let pCounter = 0;
    let tCounter = 0;
    let lastHeading = '';

    for (const block of topBlocks) {
      if (block.tagName === 'w:p') {
        const text = getParagraphText(block.xml);
        const hasGraphicOnly = !text && hasNonTextGraphicContent(block.xml);
        const isHeading =
          isHeadingStyleParagraph(block.xml) ||
          (text.length > 0 && text.length <= 65 && text.endsWith(':') && !hasPlaceholderPattern(text));
        if (isHeading && text) {
          lastHeading = text.replace(/:$/, '').trim();
        }
        // Only register non-empty paragraphs (or empty paragraphs clearly awaiting content under a heading, excluding graphic-only blocks)
        if (!hasGraphicOnly && (text || (lastHeading && pCounter < topBlocks.length - 1))) {
          slots.push({
            slotId: `P${pCounter}`,
            kind: 'paragraph',
            label: isHeading
              ? `Heading: ${text || `Paragraph ${pCounter + 1}`}`
              : lastHeading
                ? `${lastHeading} (Paragraph ${pCounter + 1})`
                : `Paragraph ${pCounter + 1}`,
            originalText: text,
            isHeaderOrLabel: isHeading && !hasPlaceholderPattern(text),
          });
        }
        pCounter++;
      } else if (block.tagName === 'w:tbl') {
        const rows = findDirectTagBlocks(block.xml, ['w:tr']);
        const colHeaders: string[] = [];
        rows.forEach((tr, rIdx) => {
          const cells = findDirectTagBlocks(tr.xml, ['w:tc']);
          cells.forEach((tc, cIdx) => {
            const pList = findDirectTagBlocks(tc.xml, ['w:p']);
            const cellText = pList
              .map((p) => getParagraphText(p.xml))
              .filter(Boolean)
              .join('\n')
              .trim();
            if (rIdx === 0) {
              colHeaders[cIdx] = cellText || `Column ${cIdx + 1}`;
            }
            const isKeyValLabel = cells.length === 2 && cIdx === 0 && !hasPlaceholderPattern(cellText);
            const isHeaderRow = rIdx === 0 && !hasPlaceholderPattern(cellText);
            const colLabel = colHeaders[cIdx] || `Col ${cIdx + 1}`;
            const rowLabel =
              cells.length === 2 && cIdx === 1 && colHeaders[0]
                ? `Table ${tCounter + 1} · Row ${rIdx + 1}`
                : `Table ${tCounter + 1} · Row ${rIdx + 1} · ${colLabel}`;

            slots.push({
              slotId: `T${tCounter}_R${rIdx}_C${cIdx}`,
              kind: 'cell',
              label: rowLabel,
              originalText: cellText,
              isHeaderOrLabel: isHeaderRow || isKeyValLabel,
              tableIndex: tCounter,
              rowIndex: rIdx,
              colIndex: cIdx,
            });
          });
        });

        tableSummaries.push({
          tableIndex: tCounter,
          headers: colHeaders,
          rowCount: rows.length,
        });
        tCounter++;
      }
    }

    return { slots, tableSummaries };
  }

  if (sourceFormat === 'xlsx') {
    const sheets = await readXlsxFile(buffer);
    const slots: StyledTemplateSlot[] = [];
    const tableSummaries: ExtractedStyledTemplate['tableSummaries'] = [];

    sheets.forEach((sheet, sIdx) => {
      const sheetName = sheet.sheet || `Sheet${sIdx + 1}`;
      const headerRow = (sheet.data[0] || []).map((v) => String(v ?? '').trim());
      tableSummaries.push({
        tableIndex: sIdx,
        headers: headerRow.filter(Boolean),
        rowCount: sheet.data.length,
      });

      sheet.data.slice(0, 60).forEach((row, rIdx) => {
        const rowNum = rIdx + 1;
        row.slice(0, 20).forEach((val, cIdx) => {
          const cellRef = `${colIndexToLetters(cIdx + 1)}${rowNum}`;
          const text = val === null || val === undefined ? '' : String(val).trim();
          const colHeader = headerRow[cIdx] || `Col ${cIdx + 1}`;
          const isHeaderRow = rIdx === 0 && text.length > 0 && !hasPlaceholderPattern(text);
          const isRowLabelCol = cIdx === 0 && row.length >= 2 && text.endsWith(':');

          if (text || (rIdx > 0 && headerRow[cIdx])) {
            slots.push({
              slotId: `X_${sIdx}_${cellRef}`,
              kind: 'cell',
              label: `${sheetName}!${cellRef} (${colHeader})`,
              originalText: text,
              isHeaderOrLabel: isHeaderRow || isRowLabelCol,
              sheetIndex: sIdx,
              cellRef,
              rowIndex: rIdx,
              colIndex: cIdx,
            });
          }
        });
      });
    });

    return { slots, tableSummaries };
  }

  if (sourceFormat === 'pdf') {
    try {
      const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      const form = pdfDoc.getForm();
      const fields = form.getFields();
      if (fields.length > 0) {
        const slots: StyledTemplateSlot[] = fields.map((field, idx) => ({
          slotId: `F_${idx}`,
          kind: 'formField',
          label: field.getName(),
          originalText: '',
          isHeaderOrLabel: false,
        }));
        return { slots, tableSummaries: [] };
      }
    } catch {
      // Fall through to text section extraction
    }

    const { text } = await extractText(new Uint8Array(buffer), { mergePages: true });
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 40);
    const slots: StyledTemplateSlot[] = lines.map((line, idx) => ({
      slotId: `P${idx}`,
      kind: 'paragraph',
      label: line.slice(0, 60),
      originalText: line,
      isHeaderOrLabel: line.length < 50 && !hasPlaceholderPattern(line),
    }));
    return { slots, tableSummaries: [] };
  }

  return { slots: [], tableSummaries: [] };
}

export async function fillWordDocxBuffer(
  originalBuffer: Buffer,
  filledFields: TemplateFilledField[],
  tableAppends?: Record<string, string[][]>
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(originalBuffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Invalid Word (.docx) template: missing word/document.xml');
  }
  const docXml = await docFile.async('string');
  const bodyOpenMatch = docXml.match(/<w:body(?:\s[^>]*)?>/);
  const bodyCloseIdx = docXml.lastIndexOf('</w:body>');
  if (!bodyOpenMatch || bodyOpenMatch.index === undefined || bodyCloseIdx === -1) {
    return originalBuffer;
  }

  const bodyStart = bodyOpenMatch.index + bodyOpenMatch[0].length;
  const bodyPrefix = docXml.slice(0, bodyStart);
  const bodyXml = docXml.slice(bodyStart, bodyCloseIdx);
  const bodySuffix = docXml.slice(bodyCloseIdx);

  const replacementMap = new Map<string, string>();
  for (const field of filledFields) {
    if (field.slotId && typeof field.value === 'string') {
      replacementMap.set(field.slotId, field.value);
    }
  }

  const topBlocks = findDirectTagBlocks(bodyXml, ['w:p', 'w:tbl']);
  let pCounter = 0;
  let tCounter = 0;
  let rebuiltBody = '';
  let bodyCursor = 0;

  for (const block of topBlocks) {
    rebuiltBody += bodyXml.slice(bodyCursor, block.start);

    if (block.tagName === 'w:p') {
      const slotId = `P${pCounter}`;
      pCounter++;
      if (replacementMap.has(slotId)) {
        rebuiltBody += replaceParagraphTextPreservingStyle(
          block.xml,
          replacementMap.get(slotId)!
        );
      } else {
        rebuiltBody += block.xml;
      }
    } else if (block.tagName === 'w:tbl') {
      const currentTableIdx = tCounter;
      tCounter++;
      const rows = findDirectTagBlocks(block.xml, ['w:tr']);
      let rebuiltTbl = '';
      let tblCursor = 0;

      rows.forEach((tr, rIdx) => {
        rebuiltTbl += block.xml.slice(tblCursor, tr.start);
        const cells = findDirectTagBlocks(tr.xml, ['w:tc']);
        let rebuiltTr = '';
        let trCursor = 0;
        let rowChanged = false;

        cells.forEach((tc, cIdx) => {
          rebuiltTr += tr.xml.slice(trCursor, tc.start);
          const cellSlotId = `T${currentTableIdx}_R${rIdx}_C${cIdx}`;
          if (replacementMap.has(cellSlotId)) {
            rebuiltTr += replaceTableCellTextPreservingStyle(
              tc.xml,
              replacementMap.get(cellSlotId)!
            );
            rowChanged = true;
          } else {
            rebuiltTr += tc.xml;
          }
          trCursor = tc.end;
        });

        rebuiltTr += tr.xml.slice(trCursor);
        rebuiltTbl += rowChanged ? rebuiltTr : tr.xml;
        tblCursor = tr.end;
      });

      // Append extra styled rows cloning the last row's formatting/shading/borders
      const extraRows = tableAppends?.[String(currentTableIdx)] || [];
      if (extraRows.length > 0 && rows.length > 0) {
        const lastRowTemplate = rows[rows.length - 1].xml;
        for (const rowValues of extraRows) {
          rebuiltTbl += replaceTableRowCells(lastRowTemplate, rowValues);
        }
      }

      rebuiltTbl += block.xml.slice(tblCursor);
      rebuiltBody += rebuiltTbl;
    } else {
      rebuiltBody += block.xml;
    }

    bodyCursor = block.end;
  }

  rebuiltBody += bodyXml.slice(bodyCursor);
  zip.file('word/document.xml', `${bodyPrefix}${rebuiltBody}${bodySuffix}`);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function updateExcelCellXml(cellXml: string, cellRef: string, value: string): string {
  // Never overwrite formulas
  if (/<f[\s>]/.test(cellXml)) return cellXml;
  const styleMatch = cellXml.match(/\bs="(\d+)"/);
  const styleAttr = styleMatch ? ` s="${styleMatch[1]}"` : '';
  return `<c r="${cellRef}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

export async function fillExcelXlsxBuffer(
  originalBuffer: Buffer,
  filledFields: TemplateFilledField[]
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(originalBuffer);
  const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  if (!workbookXml) return originalBuffer;

  // Map sheet index -> zip path (e.g. xl/worksheets/sheet1.xml)
  const relMap = new Map<string, string>();
  if (relsXml) {
    const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = relRegex.exec(relsXml)) !== null) {
      const target = m[2].startsWith('/') ? m[2].slice(1) : `xl/${m[2].replace(/^xl\//, '')}`;
      relMap.set(m[1], target);
    }
  }

  const sheetPaths: string[] = [];
  const sheetRegex = /<sheet\b[^>]*r:id="([^"]+)"[^>]*\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const resolved = relMap.get(sm[1]);
    if (resolved) sheetPaths.push(resolved);
  }
  if (sheetPaths.length === 0) {
    sheetPaths.push('xl/worksheets/sheet1.xml');
  }

  // Group replacements by sheetIndex -> Map<cellRef, value>
  const bySheet = new Map<number, Map<string, string>>();
  for (const field of filledFields) {
    const m = field.slotId.match(/^X_(\d+)_([A-Z]+\d+)$/);
    if (!m) continue;
    const sIdx = Number(m[1]);
    const cellRef = m[2];
    if (!bySheet.has(sIdx)) bySheet.set(sIdx, new Map());
    bySheet.get(sIdx)!.set(cellRef, field.value);
  }

  for (const [sIdx, cellMap] of bySheet.entries()) {
    const sheetPath = sheetPaths[sIdx];
    if (!sheetPath) continue;
    const sheetFile = zip.file(sheetPath);
    if (!sheetFile) continue;
    let sheetXml = await sheetFile.async('string');

    for (const [cellRef, value] of cellMap.entries()) {
      const existingCellRegex = new RegExp(
        `<c\\b[^>]*\\br="${cellRef}"[^>]*(?:\\/>|>[\\s\\S]*?<\\/c>)`
      );
      if (existingCellRegex.test(sheetXml)) {
        sheetXml = sheetXml.replace(existingCellRegex, (matched) =>
          updateExcelCellXml(matched, cellRef, value)
        );
      } else {
        const rowMatch = cellRef.match(/(\d+)$/);
        if (rowMatch) {
          const rowNum = rowMatch[1];
          const rowEndRegex = new RegExp(`(<row\\b[^>]*\\br="${rowNum}"[^>]*>[\\s\\S]*?)(<\\/row>)`);
          if (rowEndRegex.test(sheetXml)) {
            sheetXml = sheetXml.replace(
              rowEndRegex,
              `$1<c r="${cellRef}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>$2`
            );
          }
        }
      }
    }

    zip.file(sheetPath, sheetXml);
  }

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/* -------------------------------------------------------------------------- */
/*  Styled Word / Excel / Markdown -> PDF Rendering (pdf-lib, pure Node)      */
/* -------------------------------------------------------------------------- */

function sanitizePdfText(text: string): string {
  return String(text ?? '')
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u25CF\u25AA]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/\t/g, '  ')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function parseHexRgb(hex?: string | null) {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean) && !/^[0-9a-fA-F]{8}$/.test(clean)) {
    return null;
  }
  const rgbHex = clean.length === 8 ? clean.slice(2) : clean;
  const r = parseInt(rgbHex.slice(0, 2), 16) / 255;
  const g = parseInt(rgbHex.slice(2, 4), 16) / 255;
  const b = parseInt(rgbHex.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

function wrapLinesForPdf(
  text: string,
  font: any,
  fontSize: number,
  maxWidth: number
): string[] {
  const safeMax = Math.max(24, maxWidth);
  const paragraphs = sanitizePdfText(text).split(/\r?\n/);
  const out: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= safeMax) {
        current = candidate;
      } else {
        if (current) out.push(current);
        // Break oversized single tokens so nothing overflows cell/page bounds
        if (font.widthOfTextAtSize(word, fontSize) > safeMax) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) <= safeMax) {
              chunk += ch;
            } else {
              if (chunk) out.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) out.push(current);
  }

  return out;
}

interface DocxStyleDef {
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  colorHex?: string;
  fillHex?: string;
  align?: 'left' | 'center' | 'right';
}

function parseDocxThemeColors(themeXml?: string): Record<string, string> {
  const map: Record<string, string> = {
    dk1: '0F172A',
    lt1: 'FFFFFF',
    dk2: '1E293B',
    lt2: 'F8FAFC',
    accent1: '1D4ED8',
    accent2: '0284C7',
    accent3: '16A34A',
  };
  if (!themeXml) return map;
  const slots = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
  for (const slot of slots) {
    const m = themeXml.match(new RegExp(`<a:${slot}[^>]*>[\\s\\S]*?val="([0-9A-Fa-f]{6})"`, 'i'));
    if (m) map[slot] = m[1];
  }
  return map;
}

function resolveWordColor(xml: string, themeColors: Record<string, string>): string | undefined {
  const themeMatch = xml.match(/<w:color\b[^>]*w:themeColor="([^"]+)"/i);
  const valMatch = xml.match(/<w:color\b[^>]*w:val="([0-9A-Fa-f]{6})"/i);
  if (valMatch && valMatch[1].toLowerCase() !== 'auto') return valMatch[1];
  if (themeMatch && themeColors[themeMatch[1]]) return themeColors[themeMatch[1]];
  return undefined;
}

function parseDocxStyles(
  stylesXml: string | undefined,
  themeColors: Record<string, string>
): Map<string, DocxStyleDef> {
  const styles = new Map<string, DocxStyleDef>();
  // Sensible defaults when styles.xml omits explicit values
  styles.set('Title', { fontSize: 20, bold: true, colorHex: '0F172A' });
  styles.set('Heading1', { fontSize: 13.5, bold: true, colorHex: '1D4ED8' });
  styles.set('Heading2', { fontSize: 11.5, bold: true, colorHex: '1E293B' });
  styles.set('Heading3', { fontSize: 10.5, bold: true, colorHex: '334155' });
  if (!stylesXml) return styles;

  const styleBlocks = findDirectTagBlocks(stylesXml, ['w:style']);
  for (const blk of styleBlocks) {
    const idMatch = blk.xml.match(/w:styleId="([^"]+)"/);
    if (!idMatch) continue;
    const styleId = idMatch[1];
    const szMatch = blk.xml.match(/<w:sz\b[^>]*w:val="(\d+)"/);
    const shdMatch = blk.xml.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/i);
    const jcMatch = blk.xml.match(/<w:jc\b[^>]*w:val="(left|center|right)"/i);
    const prev = styles.get(styleId) || {};
    styles.set(styleId, {
      fontSize: szMatch ? Math.max(8, Number(szMatch[1]) / 2) : prev.fontSize,
      bold: /<w:b(?:\s+w:val="(?:true|1)"|\s*\/)?>/i.test(blk.xml) || prev.bold,
      italic: /<w:i(?:\s+w:val="(?:true|1)"|\s*\/)?>/i.test(blk.xml) || prev.italic,
      colorHex: resolveWordColor(blk.xml, themeColors) || prev.colorHex,
      fillHex: shdMatch ? shdMatch[1] : prev.fillHex,
      align: (jcMatch?.[1]?.toLowerCase() as 'left' | 'center' | 'right') || prev.align,
    });
  }
  return styles;
}

export async function renderFilledDocxToPdfBuffer(
  filledDocxBuffer: Buffer,
  fallbackTitle = 'Document'
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(filledDocxBuffer);
  const docXml = (await zip.file('word/document.xml')?.async('string')) || '';
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  const themeXml = await zip.file('word/theme/theme1.xml')?.async('string');

  const themeColors = parseDocxThemeColors(themeXml);
  const styles = parseDocxStyles(stylesXml, themeColors);

  const pgSzMatch = docXml.match(/<w:pgSz\b[^>]*w:w="(\d+)"[^>]*w:h="(\d+)"/);
  const pageWidth = pgSzMatch ? Math.max(400, Number(pgSzMatch[1]) / 20) : 595;
  const pageHeight = pgSzMatch ? Math.max(400, Number(pgSzMatch[2]) / 20) : 842;

  const marTopMatch = docXml.match(/<w:pgMar\b[^>]*w:top="(\d+)"/);
  const marRightMatch = docXml.match(/<w:pgMar\b[^>]*w:right="(\d+)"/);
  const marBottomMatch = docXml.match(/<w:pgMar\b[^>]*w:bottom="(\d+)"/);
  const marLeftMatch = docXml.match(/<w:pgMar\b[^>]*w:left="(\d+)"/);

  const marginTop = marTopMatch ? Math.max(28, Number(marTopMatch[1]) / 20) : 48;
  const marginRight = marRightMatch ? Math.max(28, Number(marRightMatch[1]) / 20) : 48;
  const marginBottom = marBottomMatch ? Math.max(28, Number(marBottomMatch[1]) / 20) : 48;
  const marginLeft = marLeftMatch ? Math.max(28, Number(marLeftMatch[1]) / 20) : 48;
  const contentWidth = pageWidth - marginLeft - marginRight;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizePdfText(fallbackTitle));
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - marginTop;

  const addNewPage = () => {
    page = pdfDoc.addPage([pageWidth, pageHeight]);
    y = pageHeight - marginTop;
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < marginBottom) {
      addNewPage();
    }
  };

  const bodyMatch = docXml.match(/<w:body(?:\s[^>]*)?>([\s\S]*)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : docXml;
  const topBlocks = findDirectTagBlocks(bodyXml, ['w:p', 'w:tbl']);

  const drawParagraphBlock = (pXml: string) => {
    const text = getParagraphText(pXml);
    const pStyleMatch = pXml.match(/<w:pStyle\s+w:val="([^"]+)"/i);
    const styleDef = pStyleMatch ? styles.get(pStyleMatch[1]) : undefined;

    const inlineSz = pXml.match(/<w:sz\b[^>]*w:val="(\d+)"/);
    const inlineBold = /<w:b(?:\s+w:val="(?:true|1)"|\s*\/)?>/i.test(pXml);
    const inlineItalic = /<w:i(?:\s+w:val="(?:true|1)"|\s*\/)?>/i.test(pXml);
    const inlineColor = resolveWordColor(pXml, themeColors);
    const inlineShd = pXml.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/i)?.[1];
    const inlineJc = pXml.match(/<w:jc\b[^>]*w:val="(left|center|right)"/i)?.[1]?.toLowerCase() as
      | 'left'
      | 'center'
      | 'right'
      | undefined;

    const fontSize = inlineSz ? Math.max(8, Number(inlineSz[1]) / 2) : styleDef?.fontSize || 10.5;
    const isBold = inlineBold || Boolean(styleDef?.bold);
    const isItalic = !isBold && (inlineItalic || Boolean(styleDef?.italic));
    const font = isBold ? fontBold : isItalic ? fontItalic : fontRegular;
    const textColor = parseHexRgb(inlineColor || styleDef?.colorHex) || rgb(0.08, 0.12, 0.2);
    const fillColor = parseHexRgb(inlineShd || styleDef?.fillHex);
    const align = inlineJc || styleDef?.align || 'left';
    const hasBottomBorder = /<w:pBdr>[\s\S]*?<w:bottom\b/i.test(pXml);

    if (!text) {
      y -= Math.max(6, fontSize * 0.65);
      return;
    }

    const lineHeight = fontSize * 1.38;
    const padX = fillColor ? 8 : 0;
    const lines = wrapLinesForPdf(text, font, fontSize, contentWidth - padX * 2);
    const blockHeight = lines.length * lineHeight + (fillColor ? 8 : 0);

    if (fillColor) {
      ensureSpace(blockHeight + 4);
      page.drawRectangle({
        x: marginLeft,
        y: y - blockHeight + 4,
        width: contentWidth,
        height: blockHeight,
        color: fillColor,
      });
      y -= 4;
    }

    for (const line of lines) {
      ensureSpace(lineHeight);
      if (line) {
        const lineW = font.widthOfTextAtSize(line, fontSize);
        let drawX = marginLeft + padX;
        if (align === 'center') drawX = marginLeft + Math.max(0, (contentWidth - lineW) / 2);
        else if (align === 'right') drawX = marginLeft + Math.max(0, contentWidth - padX - lineW);

        page.drawText(line, {
          x: drawX,
          y: y - fontSize,
          size: fontSize,
          font,
          color: textColor,
        });
      }
      y -= lineHeight;
    }

    if (fillColor) y -= 4;
    if (hasBottomBorder) {
      page.drawLine({
        start: { x: marginLeft, y: y + 2 },
        end: { x: marginLeft + contentWidth, y: y + 2 },
        thickness: 0.75,
        color: rgb(0.8, 0.85, 0.9),
      });
    }
    y -= styleDef?.bold ? 6 : 4;
  };

  for (const block of topBlocks) {
    if (block.tagName === 'w:p') {
      drawParagraphBlock(block.xml);
    } else if (block.tagName === 'w:tbl') {
      const gridCols = Array.from(block.xml.matchAll(/<w:gridCol\b[^>]*w:w="(\d+)"/g)).map((m) =>
        Number(m[1])
      );
      const rows = findDirectTagBlocks(block.xml, ['w:tr']);
      if (rows.length === 0) continue;

      const tblStyleId = block.xml.match(/<w:tblStyle\s+w:val="([^"]+)"/i)?.[1] || '';
      const hasExplicitBorders =
        /<w:tblBorders>/.test(block.xml) || !/Title/i.test(tblStyleId);

      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const tr = rows[rIdx];
        const cells = findDirectTagBlocks(tr.xml, ['w:tc']);
        if (cells.length === 0) continue;

        // Determine column widths proportional to gridCols or tcW
        const rawWidths = cells.map((tc, cIdx) => {
          const tcW = tc.xml.match(/<w:tcW\b[^>]*w:w="(\d+)"/);
          return tcW ? Number(tcW[1]) : gridCols[cIdx] || 2000;
        });
        const sumRaw = rawWidths.reduce((a, b) => a + b, 0) || cells.length;
        const colWidths = rawWidths.map((w) => (w / sumRaw) * contentWidth);

        const cellFontSize = rIdx === 0 && /Title/i.test(tblStyleId) ? 16 : 9.5;
        const lineH = cellFontSize * 1.35;
        const padX = 7;
        const padY = 6;

        const preparedCells = cells.map((tc, cIdx) => {
          const pBlocks = findDirectTagBlocks(tc.xml, ['w:p']);
          const rawText = pBlocks
            .map((p) => getParagraphText(p.xml))
            .filter(Boolean)
            .join('\n');
          const cellShd = tc.xml.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/i)?.[1];
          const cellColorHex = resolveWordColor(tc.xml, themeColors);
          const isBold =
            /<w:b(?:\s+w:val="(?:true|1)"|\s*\/)?>/i.test(tc.xml) ||
            /Title/i.test(tblStyleId);
          const font = isBold ? fontBold : fontRegular;
          const wrapped = wrapLinesForPdf(rawText, font, cellFontSize, colWidths[cIdx] - padX * 2);
          return {
            wrapped,
            font,
            fillColor:
              parseHexRgb(cellShd) ||
              (rIdx === 0 && /Title/i.test(tblStyleId) ? rgb(0.94, 0.96, 1) : null),
            textColor: parseHexRgb(cellColorHex) || rgb(0.08, 0.12, 0.2),
          };
        });

        const maxLines = Math.max(1, ...preparedCells.map((c) => c.wrapped.length));
        const trHeightMatch = tr.xml.match(/<w:trHeight\b[^>]*w:val="(\d+)"/);
        const minHeight = trHeightMatch ? Math.min(80, Number(trHeightMatch[1]) / 20) : 0;
        const rowHeight = Math.max(minHeight, maxLines * lineH + padY * 2);

        ensureSpace(rowHeight + 4);

        let curX = marginLeft;
        for (let cIdx = 0; cIdx < preparedCells.length; cIdx++) {
          const cw = colWidths[cIdx];
          const cell = preparedCells[cIdx];

          if (cell.fillColor) {
            page.drawRectangle({
              x: curX,
              y: y - rowHeight,
              width: cw,
              height: rowHeight,
              color: cell.fillColor,
            });
          }

          if (hasExplicitBorders) {
            page.drawRectangle({
              x: curX,
              y: y - rowHeight,
              width: cw,
              height: rowHeight,
              borderColor: rgb(0.82, 0.86, 0.91),
              borderWidth: 0.65,
            });
          }

          let textY = y - padY - cellFontSize;
          for (const line of cell.wrapped) {
            if (line) {
              page.drawText(line, {
                x: curX + padX,
                y: textY,
                size: cellFontSize,
                font: cell.font,
                color: cell.textColor,
              });
            }
            textY -= lineH;
          }
          curX += cw;
        }
        y -= rowHeight;
      }
      y -= 10;
    }
  }

  return Buffer.from(await pdfDoc.save());
}

function parseExcelStylesXml(stylesXml?: string): {
  cellXfs: Array<{ fillId: number; fontId: number }>;
  fills: Array<string | null>;
  fonts: Array<{ bold: boolean; colorHex?: string }>;
} {
  const fills: Array<string | null> = [];
  const fonts: Array<{ bold: boolean; colorHex?: string }> = [];
  const cellXfs: Array<{ fillId: number; fontId: number }> = [];
  if (!stylesXml) return { cellXfs, fills, fonts };

  const fillsSection = stylesXml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/)?.[1] || '';
  for (const fillBlk of findDirectTagBlocks(fillsSection, ['fill'])) {
    const fg = fillBlk.xml.match(/<fgColor\b[^>]*rgb="([0-9A-Fa-f]{6,8})"/i)?.[1];
    fills.push(fg && fg.toUpperCase() !== '00000000' ? fg : null);
  }

  const fontsSection = stylesXml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)?.[1] || '';
  for (const fontBlk of findDirectTagBlocks(fontsSection, ['font'])) {
    const bold = /<b(?:\s+val="(?:true|1)"|\s*\/)?>/i.test(fontBlk.xml);
    const colorHex = fontBlk.xml.match(/<color\b[^>]*rgb="([0-9A-Fa-f]{6,8})"/i)?.[1];
    fonts.push({ bold, colorHex });
  }

  const cellXfsSection = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
  for (const xfBlk of findDirectTagBlocks(cellXfsSection, ['xf'])) {
    const fillId = Number(xfBlk.xml.match(/\bfillId="(\d+)"/)?.[1] || 0);
    const fontId = Number(xfBlk.xml.match(/\bfontId="(\d+)"/)?.[1] || 0);
    cellXfs.push({ fillId, fontId });
  }

  return { cellXfs, fills, fonts };
}

export async function renderFilledXlsxToPdfBuffer(
  filledXlsxBuffer: Buffer,
  templateName = 'Workbook'
): Promise<Buffer> {
  const sheets = await readXlsxFile(filledXlsxBuffer);
  const zip = await JSZip.loadAsync(filledXlsxBuffer);
  const stylesXml = await zip.file('xl/styles.xml')?.async('string');
  const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
  const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  const parsedStyles = parseExcelStylesXml(stylesXml);

  // Map sheet index -> cellRef style index s="..."
  const relMap = new Map<string, string>();
  if (relsXml) {
    const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = relRegex.exec(relsXml)) !== null) {
      const target = m[2].startsWith('/') ? m[2].slice(1) : `xl/${m[2].replace(/^xl\//, '')}`;
      relMap.set(m[1], target);
    }
  }
  const sheetPaths: string[] = [];
  if (workbookXml) {
    const sheetRegex = /<sheet\b[^>]*r:id="([^"]+)"[^>]*\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRegex.exec(workbookXml)) !== null) {
      const resolved = relMap.get(sm[1]);
      if (resolved) sheetPaths.push(resolved);
    }
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizePdfText(templateName));
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const margin = 36;

  for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
    const sheet = sheets[sIdx];
    const rowsData = sheet.data || [];
    const maxCols = Math.max(1, ...rowsData.map((r) => r.length));
    const useLandscape = maxCols >= 4;
    const pageWidth = useLandscape ? 842 : 595;
    const pageHeight = useLandscape ? 595 : 842;
    const contentWidth = pageWidth - margin * 2;

    // Extract style indices per cellRef from worksheet XML
    const cellStyleIdxMap = new Map<string, number>();
    const sheetXml = sheetPaths[sIdx] ? await zip.file(sheetPaths[sIdx])?.async('string') : undefined;
    if (sheetXml) {
      const cellMatches = sheetXml.matchAll(/<c\b[^>]*\br="([A-Z]+\d+)"[^>]*\bs="(\d+)"/g);
      for (const cm of cellMatches) {
        cellStyleIdxMap.set(cm[1], Number(cm[2]));
      }
    }

    // Proportional column widths based on content length
    const weights = Array.from({ length: maxCols }, (_, cIdx) => {
      let maxLen = 8;
      for (const row of rowsData.slice(0, 60)) {
        const len = String(row[cIdx] ?? '').length;
        if (len > maxLen) maxLen = len;
      }
      return Math.min(48, Math.max(10, maxLen));
    });
    const totalWeight = weights.reduce((a, b) => a + b, 0) || maxCols;
    const colWidths = weights.map((w) => (w / totalWeight) * contentWidth);

    let page = pdfDoc.addPage([pageWidth, pageHeight]);
    let y = pageHeight - margin;

    const sheetLabel = sanitizePdfText(
      sheets.length > 1 ? `${templateName} — ${sheet.sheet}` : `${templateName} (${sheet.sheet})`
    );
    page.drawText(sheetLabel, {
      x: margin,
      y: y - 14,
      size: 13,
      font: fontBold,
      color: rgb(0.06, 0.09, 0.16),
    });
    y -= 26;

    const fontSize = maxCols > 7 ? 8 : 9;
    const lineH = fontSize * 1.32;
    const padX = 5;
    const padY = 5;

    for (let rIdx = 0; rIdx < rowsData.length; rIdx++) {
      const row = rowsData[rIdx];
      const prepared = Array.from({ length: maxCols }, (_, cIdx) => {
        const val = row[cIdx] === null || row[cIdx] === undefined ? '' : String(row[cIdx]);
        const cellRef = `${colIndexToLetters(cIdx + 1)}${rIdx + 1}`;
        const xfIdx = cellStyleIdxMap.get(cellRef);
        const xf = xfIdx !== undefined ? parsedStyles.cellXfs[xfIdx] : undefined;
        const fillHex = xf ? parsedStyles.fills[xf.fillId] : null;
        const fontMeta = xf ? parsedStyles.fonts[xf.fontId] : undefined;

        const isBold = Boolean(fontMeta?.bold) || rIdx === 0;
        const font = isBold ? fontBold : fontRegular;
        const bg =
          parseHexRgb(fillHex) ||
          (rIdx === 0 ? rgb(0.12, 0.16, 0.23) : rIdx % 2 === 1 ? rgb(0.98, 0.99, 1) : null);
        const textColor =
          parseHexRgb(fontMeta?.colorHex) ||
          (rIdx === 0 && !fillHex ? rgb(1, 1, 1) : rgb(0.08, 0.12, 0.2));

        const lines = wrapLinesForPdf(val, font, fontSize, colWidths[cIdx] - padX * 2);
        return { lines, font, bg, textColor };
      });

      const maxLines = Math.max(1, ...prepared.map((c) => c.lines.length));
      const rowHeight = maxLines * lineH + padY * 2;

      if (y - rowHeight < margin) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }

      let curX = margin;
      for (let cIdx = 0; cIdx < maxCols; cIdx++) {
        const cw = colWidths[cIdx];
        const cell = prepared[cIdx];
        if (cell.bg) {
          page.drawRectangle({
            x: curX,
            y: y - rowHeight,
            width: cw,
            height: rowHeight,
            color: cell.bg,
          });
        }
        page.drawRectangle({
          x: curX,
          y: y - rowHeight,
          width: cw,
          height: rowHeight,
          borderColor: rgb(0.82, 0.86, 0.91),
          borderWidth: 0.6,
        });

        let textY = y - padY - fontSize;
        for (const line of cell.lines) {
          if (line) {
            page.drawText(line, {
              x: curX + padX,
              y: textY,
              size: fontSize,
              font: cell.font,
              color: cell.textColor,
            });
          }
          textY -= lineH;
        }
        curX += cw;
      }
      y -= rowHeight;
    }
  }

  return Buffer.from(await pdfDoc.save());
}

export async function renderMarkdownToPdfBuffer(
  title: string,
  markdown: string
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizePdfText(title));
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const width = 595;
  const height = 842;
  const margin = 48;
  const maxWidth = width - margin * 2;
  let page = pdfDoc.addPage([width, height]);
  let y = height - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = pdfDoc.addPage([width, height]);
      y = height - margin;
    }
  };

  page.drawText(sanitizePdfText(title || 'Custom Notes'), {
    x: margin,
    y: y - 16,
    size: 16,
    font: fontBold,
    color: rgb(0.06, 0.09, 0.16),
  });
  y -= 30;

  const lines = sanitizePdfText(markdown || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      y -= 8;
      continue;
    }
    const isHeading = /^#{1,3}\s+/.test(trimmed);
    const cleanText = trimmed.replace(/^#{1,3}\s+/, '').replace(/\*\*/g, '');
    const fontSize = isHeading ? 12 : 10;
    const font = isHeading ? fontBold : fontRegular;
    const color = isHeading ? rgb(0.11, 0.31, 0.85) : rgb(0.15, 0.2, 0.28);
    const wrapped = wrapLinesForPdf(cleanText, font, fontSize, maxWidth);

    if (isHeading) y -= 4;
    for (const wLine of wrapped) {
      ensureSpace(fontSize * 1.45);
      page.drawText(wLine, {
        x: margin,
        y: y - fontSize,
        size: fontSize,
        font,
        color,
      });
      y -= fontSize * 1.45;
    }
  }

  return Buffer.from(await pdfDoc.save());
}

export async function fillPdfBuffer(
  originalBuffer: Buffer,
  filledFields: TemplateFilledField[],
  templateName: string,
  markdown: string
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.load(originalBuffer, { ignoreEncryption: true });
  const form = pdfDoc.getForm();
  const formFields = form.getFields();
  let updatedAcroForm = false;

  if (formFields.length > 0 && filledFields.some((f) => f.kind === 'formField')) {
    const fieldByLabel = new Map<string, string>();
    for (const ff of filledFields) {
      if (ff.kind === 'formField') {
        fieldByLabel.set(ff.label, ff.value);
      }
    }

    for (const pdfField of formFields) {
      const val = fieldByLabel.get(pdfField.getName());
      if (val === undefined) continue;
      try {
        const textField = form.getTextField(pdfField.getName());
        textField.setText(val);
        updatedAcroForm = true;
      } catch {
        // Non-text form widget skipped safely
      }
    }
  }

  if (!updatedAcroForm) {
    // Append cleanly formatted synthesis pages using the original document's page dimensions
    const basePage = pdfDoc.getPage(0);
    const { width, height } = basePage ? basePage.getSize() : { width: 595, height: 842 };
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const margin = 48;
    const maxWidth = width - margin * 2;
    let page = pdfDoc.addPage([width, height]);
    let y = height - margin;

    const ensureSpace = (needed: number) => {
      if (y - needed < margin) {
        page = pdfDoc.addPage([width, height]);
        y = height - margin;
      }
    };

    page.drawText(sanitizePdfText(templateName || 'Filled Template Output'), {
      x: margin,
      y,
      size: 16,
      font: fontBold,
      color: rgb(0.06, 0.09, 0.16),
    });
    y -= 26;

    const sections =
      filledFields.length > 0
        ? filledFields.map((f) => ({ heading: f.label, body: f.value }))
        : [{ heading: 'Synthesized Content', body: markdown }];

    for (const sec of sections) {
      if (!sec.body?.trim()) continue;
      ensureSpace(34);
      const safeHeading = sanitizePdfText(sec.heading).slice(0, 90);
      page.drawText(safeHeading, {
        x: margin,
        y,
        size: 11,
        font: fontBold,
        color: rgb(0.11, 0.31, 0.85),
      });
      y -= 16;

      const lines = wrapLinesForPdf(sec.body, fontRegular, 10, maxWidth);
      for (const line of lines) {
        ensureSpace(15);
        if (line) {
          page.drawText(line, {
            x: margin,
            y,
            size: 10,
            font: fontRegular,
            color: rgb(0.15, 0.2, 0.28),
          });
        }
        y -= 14;
      }
      y -= 8;
    }
  }

  const savedBytes = await pdfDoc.save();
  return Buffer.from(savedBytes);
}
