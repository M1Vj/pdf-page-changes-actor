import { fileURLToPath } from 'node:url';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { MAX_BATCH_TEXT, MAX_PAGE_TEXT } from './core.mjs';

const asset = folder => fileURLToPath(new URL('../../' + folder + '/', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')));

// Text only. Supply a byte array and local font resources, never a source URL.
// Do not render, run actions, open attachments or recover via a second parser.
export async function parsePdf(bytes, pageLimit, remainingBytes = MAX_BATCH_TEXT) {
  const task = getDocument({
    data: Uint8Array.from(bytes),
    cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'),
    useWorkerFetch: false, useSystemFonts: false, useWasm: false, disableFontFace: true,
    isEvalSupported: false, enableXfa: false, isImageDecoderSupported: false,
    stopAtErrors: true, verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    if (!pdf.numPages || pdf.numPages > pageLimit || await pdf.getPermissions() !== null) {
      throw new Error('Unsupported document');
    }
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try {
        const reader = page.streamTextContent({ disableNormalization: true }).getReader();
        let text = '';
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            const fragment = item.str + (item.hasEOL ? '\n' : '');
            const bytesRead = Buffer.byteLength(fragment);
            size += bytesRead;
            remainingBytes -= bytesRead;
            if (size > MAX_PAGE_TEXT || remainingBytes < 0) {
              // Destroy the loading task in finally. Cancelling this reader separately
              // can race PDF.js closing its message stream on the last chunk.
              throw new Error('Text limit');
            }
            text += fragment;
          }
        }
        pages.push(text);
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
