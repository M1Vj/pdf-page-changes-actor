import { makePdf } from '../src/demo.mjs';

// Only parses the fixture writer's exact uncompressed PDF subset. Never used
// by the Actor, including on a PDF.js failure. Rebuild to verify every offset.
export async function parseFixture(bytes, pageLimit) {
  const pages = [];
  for (const [, body] of bytes.toString('latin1').matchAll(/^stream\n(.+)\nendstream$/gm)) {
    if (pages.length >= pageLimit) throw new Error('Page limit');
    const text = /^BT \/F1 12 Tf 72 700 Td \((.*)\) Tj ET$/.exec(body);
    pages.push(text ? text[1].replace(/\\([\\()])/g, '$1') : null);
  }
  if (!pages.length || !makePdf(pages).equals(bytes)) throw new Error('Invalid fixture');
  return pages.map(text => text ?? '');
}
