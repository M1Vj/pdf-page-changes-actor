import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { MAX_BYTES, PRICE, VERSION, InputError, POSITION_NOTE, prepareBatch } from '../src/core.mjs';
import { EVENT, budgetAllows, deliveryKey, runBatch } from '../src/billing.mjs';
import { makePdf } from '../src/demo.mjs';
import { parsePdf, readPdf } from '../src/pdfjs.mjs';
import { parseFixture } from './minimal-parser.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const file = (documentId, bytes) => ({ documentId, pdfBase64: bytes.toString('base64') });
const doc = (id, pages) => file(id, makePdf(pages));
const initial = ['Introduction', 'Second page'];
const revised = [initial[0], 'Revised second page'];
const input = (pages = initial, options = {}) => ({
  runMode: 'extract', rightsConfirmed: true, previewOnly: false,
  documents: [doc('guide', pages)], ...options,
});
const change = (pages, baseline, options) => input(pages, { mode: 'changes', baseline, ...options });
const plan = data => prepareBatch(data, parseFixture);
const prior = initial.map((text, i) => ({
  documentId: 'guide', pageNumber: i + 1, textSha256: hash(text), normalizationVersion: VERSION,
}));

function mock() {
  const values = new Map();
  const rows = [];
  const charges = [];
  const claims = new Set();
  return {
    runId: 'test-run', values, rows, charges, claims, verifyRetryDelayMs: 0,
    aborted: () => false,
    read: async key => structuredClone(values.get(key) ?? null),
    write: async (key, value) => { values.set(key, structuredClone(value)); },
    push: async batch => { rows.push(...structuredClone(batch)); },
    readRows: async (offset, limit) => ({ total: rows.length, items: rows.slice(offset, offset + limit) }),
    canCharge: async () => true,
    claim: async key => {
      if (claims.has(key)) return false;
      claims.add(key);
      return true;
    },
    charge: async request => {
      charges.push(request);
      return { chargedCount: request.count };
    },
  };
}

async function rejectBatch(data, parser = parseFixture) {
  const io = mock();
  await assert.rejects(runBatch(data, parser, io), InputError);
  assert.deepEqual([io.charges.length, io.rows.length, io.values.size, io.claims.size], [0, 0, 0, 0]);
}

test('Given two pages, when extracted, then initial rows and the complete reusable baseline cost one event', async () => {
  const io = mock();
  const result = await runBatch(input(), parseFixture, io);
  assert.deepEqual(result, { state: 'charged', chargedCount: 1 });
  assert.deepEqual(io.rows.map(r => r.changeType), ['initial', 'initial']);
  assert.deepEqual(io.rows[0], {
    documentId: 'guide', pageNumber: 1, fileSha256: hash(makePdf(initial)), changeType: 'initial',
    priorTextSha256: null, textSha256: hash(initial[0]), text: initial[0],
    characterCount: initial[0].length, normalizationVersion: 'nfc-lf-v1',
  });
  assert.deepEqual(io.values.get('OUTPUT').nextBaseline, prior);
  assert.equal(io.values.get('OUTPUT').summary.billableDocuments, 1);
  assert.equal(io.values.get('OUTPUT').note, POSITION_NOTE);
  assert.equal(io.charges.length, 1);
  assert.equal(io.charges[0].eventName, 'pdf-delta-delivered');
});

test('When only page 2 changes, deliver it once, keep both hashes and charge zero on the next unchanged run', async () => {
  const first = await plan(input());
  const io = mock();
  await runBatch(change(revised, first.output.nextBaseline), parseFixture, io);
  const { summary, nextBaseline } = io.values.get('OUTPUT');
  assert.deepEqual(io.rows.map(r => [r.changeType, r.pageNumber, r.priorTextSha256]),
    [['changed', 2, prior[1].textSha256]]);
  assert.deepEqual(nextBaseline, [prior[0], { ...prior[1], textSha256: hash(revised[1]) }]);
  assert.equal(summary.billableDocuments, 1);
  assert.equal(io.charges[0].count, 1);

  const repeat = mock();
  await runBatch(change(revised, nextBaseline), parseFixture, repeat);
  assert.deepEqual(repeat.rows, []);
  assert.deepEqual(repeat.charges, []);
  assert.deepEqual(repeat.values.get('OUTPUT').nextBaseline, nextBaseline);
  assert.equal(repeat.values.get('OUTPUT').summary.billableDocuments, 0);
});

test('Added, removed and empty pages compare by position, with no removed text', async () => {
  const added = await plan(change([...initial, 'Appendix'], prior));
  assert.deepEqual(added.rows.map(r => [r.changeType, r.pageNumber, r.priorTextSha256]), [['added', 3, null]]);
  const dropped = await plan(change([initial[0]], prior));
  assert.deepEqual(dropped.rows.map(r => [r.changeType, r.pageNumber, r.textSha256, 'text' in r]),
    [['removed', 2, null, false]]);
  assert.deepEqual(dropped.output.nextBaseline, [prior[0]]);
  assert.equal(dropped.output.summary.billableDocuments, 1);
  const empty = await plan(change([initial[0], null], prior));
  assert.deepEqual(empty.rows.map(r => [r.changeType, r.textSha256]), [['changed', hash('')]]);
  const shifted = await plan(change(['Foreword', ...initial], prior));
  assert.deepEqual(shifted.rows.map(r => r.changeType), ['changed', 'changed', 'added']);
});

test('Page text uses NFC, LF, UTF-8 SHA-256 and code point counts, with optional text suppression', async () => {
  const parser = async () => ['Cafe\u0301\r\nA\rB😀'];
  const expected = 'Café\nA\nB😀';
  const { rows } = await prepareBatch(input(['one']), parser);
  assert.equal(rows[0].text, expected);
  assert.equal(rows[0].characterCount, 9);
  assert.equal(rows[0].textSha256, hash(expected));
  const hidden = await prepareBatch(input(['one'], { includeText: false }), parser);
  assert.equal('text' in hidden.rows[0], false);
  assert.equal(hidden.rows[0].textSha256, rows[0].textSha256);
  assert.equal(hidden.output.summary.billableDocuments, 1);
});

test('Demo ignores supplied files and shows only page 2 for free', async () => {
  const io = mock();
  await runBatch({ documents: [null], previewOnly: true }, parseFixture, io);
  assert.deepEqual(io.rows.map(r => [r.pageNumber, r.changeType]), [[2, 'changed']]);
  assert.equal(io.values.get('OUTPUT').nextBaseline.length, 2);
  assert.equal(io.values.get('OUTPUT').summary.maximumEventCostUsd, 0);
  assert.deepEqual(io.charges, []);
});

test('Default extract preview validates everything and exposes counts and price only', async () => {
  const io = mock();
  const data = input();
  delete data.previewOnly;
  await runBatch(data, parseFixture, io);
  assert.deepEqual(io.rows, []);
  assert.deepEqual(io.charges, []);
  const output = io.values.get('OUTPUT');
  assert.equal(output.summary.fileCount, 1);
  assert.equal(output.summary.pageCount, 2);
  assert.equal(output.summary.billableDocuments, 0);
  assert.equal(output.summary.maximumEventCostUsd, 0.003);
  assert.equal('nextBaseline' in output, false);
  assert.doesNotMatch(JSON.stringify(output), /[0-9a-f]{64}|Introduction|Second page/);
  await rejectBatch(input([null], { previewOnly: true }));
});

const encrypted = Buffer.from(makePdf(['secret']).toString().replace('/Root', '/Encrypt'));
const wrongXref = Buffer.from(makePdf(['other']).toString().replace(/startxref\n\d+/, 'startxref\n2'));
const damaged = Buffer.from(makePdf(['other']).toString().replace('endobj', 'badobj'));
for (const [reason, invalid] of [
  ['encrypted', file('b', encrypted)], ['image-only', doc('b', [null])], ['whitespace', doc('b', ['  '])],
  ['bad header', file('b', Buffer.from('plain'))], ['bad trailer', file('b', wrongXref)],
  ['broken PDF object', file('b', damaged)], ['duplicate file hash', doc('b', initial)],
  ['duplicate ID', doc('guide', revised)], ['non-canonical base64', { documentId: 'b', pdfBase64: 'YQ==!' }],
]) {
  test('A valid file followed by ' + reason + ' rejects the whole batch before any write or charge', async () => {
    await rejectBatch(input(initial, { documents: [doc('guide', initial), invalid] }));
  });
}

test('The rights gate, strict form fields, escaped encryption names and parser failures precede billing', async () => {
  for (const options of [
    { rightsConfirmed: false }, { rightsConfirmed: 'true' }, { mode: 'other' }, { runMode: 'fetch' },
    { previewOnly: 'false' }, { includeText: 1 }, { documents: [] },
    { documents: Array.from({ length: 11 }, (_, i) => doc('d' + i, [String(i)])) },
    ...['', 'a.b', 'a/b', 'x'.repeat(65), 'bad\n'].map(id => ({ documents: [doc(id, initial)] })),
  ]) await rejectBatch(input(initial, options));
  const escaped = file('guide', Buffer.from(encrypted.toString().replace('/Encrypt', '/#45ncrypt')));
  await rejectBatch(input(initial, { documents: [escaped] }), async () => ['would otherwise pass']);
  for (const pages of [[], [undefined], ['ok', null], ['\ud800'], ['a'.repeat(1024 * 1024 + 1)]]) {
    await rejectBatch(input(Array(Math.max(1, pages.length)).fill('one')), async () => pages);
  }
  await assert.rejects(prepareBatch(input(), async () => { throw new Error('private details'); }),
    error => error instanceof InputError && !error.message.includes('private details'));
});

test('a per-file deadline on the second PDF fails the batch before any write, claim or charge', async () => {
  let parsed = 0;
  let timeout;
  const parser = async (bytes, limit, remaining) => {
    if (++parsed === 1) return parseFixture(bytes, limit, remaining);
    try {
      return await parsePdf(bytes, limit, remaining, 1);
    } catch (error) {
      timeout = error.message;
      throw error;
    }
  };
  await rejectBatch(input(initial, { documents: [doc('a', initial), doc('b', revised)] }), parser);
  assert.equal(parsed, 2);
  assert.equal(timeout, 'PDF parse timeout');
});

test('an abort during a stalled page read destroys the loading task exactly once', async () => {
  const port = new EventEmitter();
  const started = Promise.withResolvers();
  const stalled = Promise.withResolvers();
  let destroyed = 0;
  let cleaned = 0;
  const reader = { read() { started.resolve(); return stalled.promise; } };
  const page = { streamTextContent: () => ({ getReader: () => reader }), cleanup() { cleaned++; } };
  const task = {
    promise: Promise.resolve({ numPages: 1, getPermissions: async () => null, getPage: async () => page }),
    async destroy() { destroyed++; stalled.reject(new Error('aborted')); },
  };
  const result = readPdf(task, 1, 100, port);
  await started.promise;
  port.emit('message', 'abort');
  await assert.rejects(result, /aborted/);
  assert.deepEqual([destroyed, cleaned, port.listenerCount('message')], [1, 1, 0]);
});

test('Incomplete or invalid baselines never write or charge. Input order is irrelevant', async () => {
  for (const baseline of [
    [], [prior[1]], [prior[0], prior[0]], [prior[0], { ...prior[1], pageNumber: 3 }],
    [{ ...prior[0], normalizationVersion: 'old' }], [{ ...prior[0], pageNumber: 1.1 }],
    [{ ...prior[0], textSha256: 'wrong' }], [...prior, { ...prior[0], documentId: 'unknown' }],
  ]) await rejectBatch(change(revised, baseline));
  await rejectBatch(change(revised, prior, { documents: [doc('guide', revised), doc('other', ['Another'])] }));
  await rejectBatch(input(initial, { baseline: prior }));
  assert.equal((await plan(change(initial, [...prior].reverse()))).rows.length, 0);
});

test('Byte and page limits cover the whole batch, including the 100 and 250 page boundaries', async () => {
  await rejectBatch(input(initial, { documents: [file('guide', Buffer.alloc(MAX_BYTES + 1))] }));
  await rejectBatch(input(initial, { documents: [doc('guide', initial), file('b', Buffer.alloc(MAX_BYTES))] }));
  const pages = (prefix, size) => doc(prefix, Array.from({ length: size }, (_, i) => prefix + i));
  const documents = [pages('A', 100), pages('B', 100), pages('C', 50)];
  const exact = await plan(input(initial, { documents }));
  assert.equal(exact.output.summary.pageCount, 250);
  assert.equal(exact.output.nextBaseline.length, 250);
  await rejectBatch(input(initial, { documents: [pages('A', 101)] }));
  await rejectBatch(input(initial, { documents: [...documents, pages('D', 1)] }));
  await rejectBatch(input(initial, { documents: [documents[0], documents[1], pages('D', 51)] }));
});

test('Only distinct documents with rows are billed, in one batch after durable read-back', async () => {
  const before = await plan(input(initial, { documents: [doc('a', initial), doc('b', ['B']), doc('c', ['C'])] }));
  const documents = [doc('a', initial), doc('b', ['B+']), doc('c', Array(12).fill('C+'))];
  const io = mock();
  const request = io.charge;
  io.charge = async event => {
    assert.equal(io.values.get('BILLING').state, 'pending');
    assert.equal(io.values.get('OUTPUT').nextBaseline.length, 15);
    assert.equal(io.rows.length, 13);
    return request(event);
  };
  const result = await runBatch(change(initial, before.output.nextBaseline, { documents }), parseFixture, io);
  assert.equal(result.chargedCount, 2);
  assert.deepEqual(io.charges.map(r => r.count), [2]);
  assert.deepEqual(io.values.get('BILLING').deliveryKeys, ['b', 'c'].map(id => deliveryKey(io.runId, id)).sort());
  assert.equal(io.values.get('OUTPUT').summary.maximumEventCostUsd, 0.006);
});

for (const [name, perEventPrices, allowed] of [
  ['default start fee', { [EVENT]: 0.003, 'apify-actor-start': 0.00005 }, true],
  ['tiered event', { [EVENT]: 0 }, true],
  ['automatic row fee', { [EVENT]: 0.003, 'apify-default-dataset-item': 0.0005 }, false],
]) {
  test(name + ' respects the paid delivery gate', async () => {
    const io = mock();
    io.canCharge = count => budgetAllows({ isPayPerEvent: true, perEventPrices }, 1, count);
    const batch = runBatch(input(), parseFixture, io);
    if (allowed) {
      assert.equal((await batch).state, 'charged');
      assert.deepEqual(io.charges.map(c => [c.eventName, c.count]), [[EVENT, 1]]);
    } else {
      await assert.rejects(batch, InputError);
      assert.deepEqual([io.rows.length, io.values.size, io.claims.size, io.charges.length], [0, 0, 0, 0]);
    }
  });
}

test('an automatic row fee blocks demo delivery', async () => {
  const io = mock();
  io.hasRowFee = () => true;
  await assert.rejects(runBatch({}, parseFixture, io), InputError);
  assert.equal(io.rows.length + io.charges.length, 0);
});

for (const lag of [1, 3]) {
  test('dataset lag for ' + lag + ' reads retries only verification, at most three times', async () => {
    const io = mock();
    const read = io.readRows;
    let attempts = 0;
    io.readRows = async (...args) => ++attempts <= lag ? { total: 0, items: [] } : read(...args);
    const batch = runBatch(input(), parseFixture, io);
    if (lag === 1) assert.equal((await batch).chargedCount, 1);
    else await assert.rejects(batch, /Dataset mismatch/);
    assert.equal(attempts, lag === 1 ? 2 : 3);
    assert.equal(io.charges.length, lag === 1 ? 1 : 0);
    assert.equal(io.rows.length, 2);
    assert.equal(io.claims.size, 1);
  });
}

test('Missing events, exhausted budget and aborts fail closed', async () => {
  const pricing = { isPayPerEvent: true, perEventPrices: { [EVENT]: 0.003 } };
  assert.equal(budgetAllows(pricing, 2, 2), true);
  assert.equal(budgetAllows(pricing, 1, 2), false);
  assert.equal(budgetAllows(pricing, undefined, 1), false);
  assert.equal(budgetAllows({ ...pricing, isPayPerEvent: false }, 1, 1), false);
  assert.equal(budgetAllows({ ...pricing, perEventPrices: undefined }, 2, 1), false);
  assert.equal(budgetAllows({ ...pricing, perEventPrices: Object.create(pricing.perEventPrices) }, 2, 1), false);
  for (const fault of [{ aborted: () => true }, { canCharge: () => false }, { runId: null }]) {
    const io = Object.assign(mock(), fault);
    await assert.rejects(runBatch(input(), parseFixture, io));
    assert.deepEqual([io.rows.length, io.values.size, io.charges.length], [0, 0, 0]);
  }
});

test('Partial writes, corrupt read-back, late cancellation and falling budget cause zero charge requests', async () => {
  for (const fault of [
    io => { io.push = async rows => { io.rows.push(rows[0]); }; },
    io => { io.write = async () => { throw new Error('write failed'); }; },
    io => { io.readRows = async () => ({ total: 2, items: [{}, {}] }); },
    io => { io.read = async key => key === 'OUTPUT' ? {} : null; },
    io => { io.read = async key => key === 'BILLING' ? null : io.values.get(key); },
    io => { io.aborted = () => io.rows.length > 0; },
    io => { io.canCharge = () => io.rows.length === 0; },
  ]) {
    const io = mock();
    fault(io);
    await assert.rejects(runBatch(input(), parseFixture, io));
    assert.deepEqual(io.charges, []);
  }
});

test('An identical run, a concurrent claim and a lost acknowledgement never cause a second charge', async () => {
  assert.equal(deliveryKey('r', 'a'), deliveryKey('r', 'a'));
  assert.notEqual(deliveryKey('r', 'a'), deliveryKey('r2', 'a'));
  for (const outcome of ['success', 'timeout', 'empty', 'zero', 'receipt-loss']) {
    const io = mock();
    const submit = io.charge;
    io.charge = async request => {
      const response = await submit(request);
      if (outcome === 'timeout') throw new Error('Ack lost');
      if (outcome === 'empty') return {};
      if (outcome === 'zero') return { chargedCount: 0 };
      if (outcome === 'receipt-loss') io.write = async () => { throw new Error('Ack storage failed'); };
      return response;
    };
    const first = await runBatch(input(), parseFixture, io);
    const again = await runBatch(input(), parseFixture, io);
    assert.equal(first.state, outcome === 'success' ? 'charged' : outcome === 'zero' ? 'not_charged' : 'unresolved');
    assert.equal(again.chargedCount, 0);
    assert.equal(io.charges.length, 1);
    assert.equal(io.rows.length, 2);
    assert.equal(io.charges[0].idempotencyKey, io.values.get('BILLING').idempotencyKey);
  }
  const concurrent = mock();
  const results = await Promise.allSettled([1, 2].map(() => runBatch(input(), parseFixture, concurrent)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(concurrent.charges.length, 1);
  assert.equal(concurrent.rows.length, 2);
});

test('Store copy contains no off-platform terms. Schemas and event price match the implementation', () => {
  const read = filename => readFileSync(new URL('../.actor/' + filename, import.meta.url), 'utf8');
  const copy = read('README.md');
  assert.doesNotMatch(copy, /worker|workers\.dev|x402|usdc|rapidapi|api[_ ]?key|payto|payment_mode|402|smithery|ghcr/i);
  assert.ok(copy.includes(POSITION_NOTE));
  const manifest = JSON.parse(read('actor.json'));
  assert.equal(manifest.usesStandbyMode, false);
  assert.deepEqual(manifest.defaultRunOptions, { timeoutSecs: 300, memoryMbytes: 2048 });
  for (const schema of [manifest.input, manifest.output, manifest.storages.dataset]) JSON.parse(read(schema));
  const { properties } = JSON.parse(read(manifest.input));
  assert.equal(properties.runMode.default, 'synthetic_demo');
  assert.equal(properties.previewOnly.default, true);
  assert.equal(properties.rightsConfirmed.default, false);
  const prices = JSON.parse(read('pay_per_event.json'));
  assert.deepEqual(Object.keys(prices), [EVENT]);
  assert.equal(prices[EVENT].eventPriceUsd, 0.003);
  assert.equal(prices[EVENT].eventPriceUsd, PRICE);
  assert.ok(copy.includes('$' + PRICE.toFixed(3)));
});
