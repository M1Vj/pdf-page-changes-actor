import { createHash } from 'node:crypto';
import { makePdf } from './demo.mjs';
import { checkClassicTable } from './structure.mjs';

export const VERSION = 'nfc-lf-v1';
export const PRICE = 0.003;
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_PAGE_TEXT = 1024 * 1024;
export const MAX_BATCH_TEXT = 8 * MAX_PAGE_TEXT;
export const POSITION_NOTE = 'Compares by 1-based page position; inserting a page can shift later page matches. An empty text page is not proof of deletion.';
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const normalize = text => text.normalize('NFC').replace(/\r\n?/g, '\n');

export class InputError extends Error {}
function requireValid(ok, message) {
  if (!ok) throw new InputError(message);
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const hashPattern = /^[0-9a-f]{64}$/;

function decodeBatch(documents) {
  requireValid(Array.isArray(documents) && documents.length >= 1 && documents.length <= 10,
    'Supply 1 to 10 documents.');
  let remaining = MAX_BYTES;
  const ids = new Set();
  const hashes = new Set();
  return documents.map(doc => {
    requireValid(isRecord(doc) && Object.keys(doc).length === 2 &&
      typeof doc.documentId === 'string' && idPattern.test(doc.documentId) &&
      !ids.has(doc.documentId), 'Invalid or duplicate document ID.');
    const { documentId, pdfBase64 } = doc;
    ids.add(documentId);
    requireValid(typeof pdfBase64 === 'string' && pdfBase64.length > 0 &&
      pdfBase64.length <= 4 * Math.ceil(remaining / 3), 'Missing PDF or batch exceeds 4 MiB.');
    const bytes = Buffer.from(pdfBase64, 'base64');
    requireValid(bytes.length <= remaining && bytes.toString('base64') === pdfBase64,
      'Invalid base64 or batch exceeds 4 MiB.');
    remaining -= bytes.length;
    const fileSha256 = sha256(bytes);
    requireValid(!hashes.has(fileSha256), 'Duplicate PDF bytes.');
    hashes.add(fileSha256);
    const declaredPages = checkEnvelope(bytes);
    return { documentId, fileSha256, bytes, declaredPages };
  });
}

function checkEnvelope(bytes) {
  const data = bytes.toString('latin1');
  requireValid(/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(data), 'Invalid PDF header.');
  // PDF names can contain hex escapes. Refuse encryption even with an empty password.
  const names = data.replace(/#([\da-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  requireValid(!/\/Encrypt(?=[\s\0/()<>\[\]%]|$)/.test(names), 'Encrypted PDFs are unsupported.');
  const end = /startxref\s+(\d{1,10})\s+%%EOF\s*$/.exec(data.slice(-1024));
  const offset = Number(end?.[1]);
  requireValid(offset > 0 && offset < bytes.length &&
    /^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(data.slice(offset, offset + 64)), 'Invalid PDF trailer.');
  try {
    return checkClassicTable(data, offset);
  } catch {
    throw new InputError('Invalid PDF structure.');
  }
}

function validateBaseline(mode, baseline, documents) {
  const prior = new Map(documents.map(({ documentId }) => [documentId, new Map()]));
  requireValid(Array.isArray(baseline) && baseline.length <= 250, 'Invalid baseline size.');
  if (mode === 'all') {
    requireValid(baseline.length === 0, 'Use changes mode with a baseline.');
    return prior;
  }
  for (const entry of baseline) {
    requireValid(isRecord(entry) && Object.keys(entry).length === 4 &&
      prior.has(entry.documentId) && entry.normalizationVersion === VERSION &&
      typeof entry.textSha256 === 'string' && hashPattern.test(entry.textSha256) &&
      Number.isInteger(entry.pageNumber) && entry.pageNumber >= 1 && entry.pageNumber <= 100,
    'Invalid baseline record or normalization version.');
    const pages = prior.get(entry.documentId);
    requireValid(!pages.has(entry.pageNumber), 'Duplicate baseline page.');
    pages.set(entry.pageNumber, entry.textSha256);
  }
  for (const pages of prior.values()) {
    requireValid(pages.size > 0 && Math.max(...pages.keys()) === pages.size,
      'Provide one complete baseline starting at page 1 for each document.');
  }
  return prior;
}

function demo() {
  const documentId = 'sample-manual';
  const original = ['Operations manual', 'Review every six months.'];
  const baseline = original.map((text, index) => ({
    documentId, pageNumber: index + 1, textSha256: sha256(text), normalizationVersion: VERSION,
  }));
  const pdfBase64 = makePdf([original[0], 'Review every three months.']).toString('base64');
  return {
    mode: 'changes', documents: [{ documentId, pdfBase64 }], baseline,
    previewOnly: false, includeText: true, rightsConfirmed: true,
  };
}

// The injected parser accepts bytes, a page and text ceiling, and must return every
// page in order or reject. Nothing escapes this function until all files pass.
export async function prepareBatch(input, parsePdf) {
  requireValid(isRecord(input), 'Supply a JSON object.');
  const { runMode = 'synthetic_demo' } = input;
  requireValid(['extract', 'synthetic_demo'].includes(runMode), 'Invalid run mode.');
  const synthetic = runMode === 'synthetic_demo';
  const { mode = 'all', includeText = true, previewOnly = true, rightsConfirmed,
    documents, baseline = [] } = synthetic ? demo() : input;
  requireValid(rightsConfirmed === true, 'Confirm document rights before extraction.');
  requireValid(['all', 'changes'].includes(mode) && typeof previewOnly === 'boolean' &&
    typeof includeText === 'boolean', 'Invalid mode or checkbox.');
  const files = decodeBatch(documents);
  const prior = validateBaseline(mode, baseline, files);
  const rows = [];
  const nextBaseline = [];
  const filesSummary = [];
  const eligibleIds = [];
  let pageCount = 0;
  let textBytes = 0;
  for (const { documentId, fileSha256, bytes, declaredPages } of files) {
    const limit = Math.min(100, 250 - pageCount);
    requireValid(limit > 0, 'More than 250 pages in batch.');
    requireValid(declaredPages === undefined || (declaredPages > 0 && declaredPages <= limit),
      'Invalid declared page count. Maximum 100 per file and 250 total.');
    let pages;
    try {
      pages = await parsePdf(bytes, limit, MAX_BATCH_TEXT - textBytes);
    } catch {
      throw new InputError('Cannot read a complete PDF within the page and text limits.');
    }
    requireValid(Array.isArray(pages) && pages.length > 0 && pages.length <= limit,
      'Invalid page count. Maximum 100 per file and 250 total.');
    requireValid(declaredPages === undefined || declaredPages === pages.length, 'Incomplete PDF page tree.');
    pageCount += pages.length;
    let hasText = false;
    const previous = prior.get(documentId);
    let emitted = 0;
    for (let i = 0; i < Math.max(pages.length, previous.size); i++) {
      const pageNumber = i + 1;
      const priorTextSha256 = previous.get(pageNumber) ?? null;
      const removed = i >= pages.length;
      let textSha256 = null;
      let text;
      if (!removed) {
        requireValid(typeof pages[i] === 'string' && pages[i].isWellFormed(), 'Incomplete page text.');
        text = normalize(pages[i]);
        const length = Buffer.byteLength(text);
        textBytes += length;
        requireValid(length <= MAX_PAGE_TEXT && textBytes <= MAX_BATCH_TEXT, 'Text size limit exceeded.');
        hasText ||= text.trim().length > 0;
        textSha256 = sha256(text);
        if (!previewOnly) nextBaseline.push({ documentId, pageNumber, textSha256, normalizationVersion: VERSION });
        if (textSha256 === priorTextSha256) continue;
      }
      emitted++;
      if (previewOnly) continue;
      const changeType = removed ? 'removed' : mode === 'all' ? 'initial' :
        priorTextSha256 === null ? 'added' : 'changed';
      rows.push({
        documentId, fileSha256, pageNumber, changeType, priorTextSha256, textSha256,
        ...(includeText && !removed ? { text } : {}),
        characterCount: removed ? 0 : [...text].length, normalizationVersion: VERSION,
      });
    }
    requireValid(hasText, 'No embedded text in a PDF. Scans require OCR before submission.');
    filesSummary.push({ documentId, pageCount: pages.length, matchingOutputPages: emitted });
    if (emitted > 0) eligibleIds.push(documentId);
  }
  const billableIds = synthetic || previewOnly ? [] : eligibleIds;
  const summary = {
    runMode, mode, previewOnly, fileCount: files.length, pageCount, files: filesSummary,
    rowCount: rows.length, billableDocuments: billableIds.length,
    maximumEventCostUsd: synthetic ? 0 : Number((eligibleIds.length * PRICE).toFixed(3)),
  };
  return {
    rows, billableIds,
    output: { summary, note: POSITION_NOTE, ...(previewOnly ? {} : { nextBaseline }) },
  };
}
