import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { prepareBatch, InputError } from '../src/core.mjs';
import { parsePdf } from '../src/pdfjs.mjs';
import { makePdf } from '../src/demo.mjs';

const extract = (pdf, options = {}) => prepareBatch({
  runMode: 'extract', rightsConfirmed: true, previewOnly: false,
  documents: [{ documentId: 'guide', pdfBase64: pdf.toString('base64') }], ...options,
}, parsePdf);

test('Installed PDF.js reads the free demo and a real revision, then omits unchanged pages', async () => {
  assert.equal(version, '5.4.296');
  const demo = await prepareBatch({}, parsePdf);
  assert.deepEqual(demo.rows.map(r => [r.changeType, r.pageNumber]), [['changed', 2]]);
  assert.equal(demo.output.nextBaseline.length, 2);
  assert.equal(demo.output.summary.billableDocuments, 0);
  const first = await extract(makePdf(['Welcome', 'Version one']));
  assert.deepEqual(first.rows.map(r => r.text), ['Welcome', 'Version one']);
  const pdf = makePdf(['Welcome', 'Version two']);
  const second = await extract(pdf, { mode: 'changes', baseline: first.output.nextBaseline });
  assert.deepEqual(second.rows.map(r => [r.pageNumber, r.text]), [[2, 'Version two']]);
  const third = await extract(pdf, { mode: 'changes', baseline: second.output.nextBaseline });
  assert.deepEqual(third.rows, []);
  assert.equal(third.output.summary.billableDocuments, 0);
});

test('Image-only, malformed, encrypted and over-limit files are rejected by the production path', async () => {
  const source = makePdf(['A', 'B']).toString();
  for (const [original, replacement] of [
    ['/Root', '/Encrypt'], ['endobj', 'badobj'], ['/Contents 7', '/Contents 9'],
    ['/Count 2', '/Count 3'], ['6 0 R', '9 0 R'], ['0000000009', '0000000003'],
    ['endstream', 'endstreaM'], ['/Length 32', '/Length 99'],
  ]) {
    const damaged = source.replace(original, replacement);
    assert.notEqual(damaged, source, 'Fault was not injected: ' + original);
    await assert.rejects(extract(Buffer.from(damaged)), InputError);
  }
  await assert.rejects(extract(makePdf([null])), InputError);
  await assert.rejects(parsePdf(makePdf(['A', 'B']), 1));
  await assert.rejects(parsePdf(makePdf(['A', 'B']), 2, 1));
  const mixed = await extract(makePdf(['A', null]));
  assert.equal(mixed.rows[1].characterCount, 0);
});

test('Deflated text is read from bytes without opening a document action or requesting its URI', async t => {
  // Rebuild cross-reference offsets after adding compression and a catalog action.
  const compressed = deflateSync('BT /F1 12 Tf 72 700 Td (Compressed) Tj ET');
  const source = makePdf(['A']).toString().split('xref\n')[0]
    .replace('/Pages 2 0 R', '/Pages 2 0 R /OpenAction << /S /URI /URI (https://example.invalid/) >>')
    .replace(/<< \/Length \d+ >>\nstream\n.*?\nendstream/s, () =>
      '<< /Filter /FlateDecode /Length ' + compressed.length + ' >>\nstream\n' +
      compressed.toString('latin1') + '\nendstream');
  const offsets = [...source.matchAll(/^\d+ 0 obj$/gm)].map(m => String(m.index).padStart(10, '0') + ' 00000 n \n');
  const pdf = Buffer.from(source + 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + source.length + '\n%%EOF\n', 'latin1');
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network'); });
  const result = await extract(pdf);
  assert.equal(result.rows[0].text, 'Compressed');
  assert.equal(network.mock.callCount(), 0);
});
