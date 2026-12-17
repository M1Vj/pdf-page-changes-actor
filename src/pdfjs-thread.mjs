import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readPdf } from './pdfjs.mjs';

const asset = folder => fileURLToPath(new URL('../../' + folder + '/', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')));
const { bytes, pageLimit, remainingBytes } = workerData;

// Text only. Supply bytes and local fonts, never a source URL or a fallback parser.
const task = getDocument({
  data: Uint8Array.from(bytes),
  cMapUrl: asset('cmaps'), cMapPacked: true, standardFontDataUrl: asset('standard_fonts'),
  useWorkerFetch: false, useSystemFonts: false, useWasm: false, disableFontFace: true,
  isEvalSupported: false, enableXfa: false, isImageDecoderSupported: false,
  stopAtErrors: true, verbosity: VerbosityLevel.ERRORS,
});
parentPort.postMessage(await readPdf(task, pageLimit, remainingBytes, parentPort));
