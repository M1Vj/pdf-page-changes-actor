import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { MAX_BATCH_TEXT, MAX_PAGE_TEXT } from './core.mjs';

// A timer inside PDF.js cannot interrupt synchronous decompression. Keep the
// deadline on the Actor thread and parse one file at a time in isolation.
export async function parsePdf(bytes, pageLimit, remainingBytes = MAX_BATCH_TEXT, timeoutMs = 20_000) {
  const parser = new Worker(new URL('./pdfjs-thread.mjs', import.meta.url), {
    workerData: { bytes, pageLimit, remainingBytes },
  });
  let timer;
  let expired = false;
  try {
    return await new Promise((resolve, reject) => {
      parser.once('message', resolve);
      parser.once('error', reject);
      parser.once('exit', () => reject(new Error('Parser exited without a result')));
      timer = setTimeout(() => {
        expired = true;
        parser.postMessage('abort');
        reject(new Error('PDF parse timeout'));
      }, timeoutMs);
    });
  } finally {
    clearTimeout(timer);
    // Give a responsive task a short window to destroy its streams. A wedged
    // task cannot process the message, so always terminate the thread.
    if (expired) await delay(50);
    await parser.terminate();
  }
}

export async function readPdf(task, pageLimit, remainingBytes, port) {
  let destroying;
  const destroy = () => destroying ??= task.destroy();
  const abort = () => { destroy().catch(() => {}); };
  port.once('message', abort);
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
    port.off('message', abort);
    await destroy();
  }
}
