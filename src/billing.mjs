import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { InputError, prepareBatch, sha256 } from './core.mjs';

export const EVENT = 'pdf-delta-delivered';
export const hasRowFee = prices => Number(prices?.['apify-default-dataset-item']) > 0;
export const deliveryKey = (runId, documentId) => sha256(JSON.stringify([runId, documentId]));

export function budgetAllows(pricing, available, count) {
  const prices = pricing?.perEventPrices;
  return pricing?.isPayPerEvent === true && Object.hasOwn(prices ?? {}, EVENT) && !hasRowFee(prices) &&
    typeof available === 'number' && available >= count;
}

function ensureActive(io) {
  if (io.aborted()) throw new InputError('Run interrupted before billing.');
}

async function checkBudget(io, count) {
  if (await io.canCharge(count) !== true) {
    throw new InputError('Insufficient event budget or pricing unavailable. No charge attempted.');
  }
  ensureActive(io);
}

async function verifyDelivery(io, rows, output) {
  if (!isDeepStrictEqual(await io.read('OUTPUT'), output)) throw new Error('Receipt mismatch');
  for (let attempt = 1; ; attempt++) {
    ensureActive(io);
    try {
      return await verifyRows(io, rows);
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(io.verifyRetryDelayMs ?? 150);
    }
  }
}

async function verifyRows(io, rows) {
  for (let offset = 0; offset < rows.length;) {
    const { total, items } = await io.readRows(offset, 10);
    if (total !== rows.length || !items.length ||
        !isDeepStrictEqual(items, rows.slice(offset, offset + items.length))) {
      throw new Error('Dataset mismatch');
    }
    offset += items.length;
  }
}

// All paid documents share one quantity request. Never loop over individual
// charge calls: a failure partway through would leave an irreconcilable batch.
export async function runBatch(input, parsePdf, io) {
  const { rows, output, billableIds } = await prepareBatch(input, parsePdf);
  const count = billableIds.length;
  ensureActive(io);
  if (count === 0) {
    if (rows.length && io.hasRowFee?.()) throw new InputError('Automatic dataset fees must be disabled.');
    if (rows.length) await io.push(rows);
    await io.write('OUTPUT', output);
    return { state: 'free', chargedCount: 0 };
  }

  if (!io.runId) throw new InputError('A platform run is required for paid delivery.');
  const deliveryKeys = billableIds.map(id => deliveryKey(io.runId, id)).sort();
  const idempotencyKey = sha256(JSON.stringify(deliveryKeys));
  const previous = await io.read('BILLING');
  if (previous != null) {
    if (previous.idempotencyKey !== idempotencyKey) throw new Error('Run already reserved');
    return { state: previous.state === 'charged' ? 'already_charged' : 'unresolved', chargedCount: 0 };
  }
  await checkBudget(io, count);
  // Atomic per-run claim guards overlapping restarts before even appending rows.
  if (await io.claim(sha256(io.runId)) !== true) throw new Error('Prior delivery attempt');
  ensureActive(io);
  await io.push(rows);
  await io.write('OUTPUT', output);
  await verifyDelivery(io, rows, output);

  const receipt = { deliveryKeys, idempotencyKey, count, state: 'pending' };
  await io.write('BILLING', receipt);
  if (!isDeepStrictEqual(await io.read('BILLING'), receipt)) throw new Error('Reservation mismatch');
  await checkBudget(io, count);

  // A lost response is not evidence of zero charges. Retain the reservation
  // through all ambiguous outcomes. Only the platform ledger can resolve them.
  let state = 'unresolved';
  let chargedCount = null;
  try {
    const result = await io.charge({ eventName: EVENT, count, idempotencyKey });
    if (Number.isInteger(result?.chargedCount) && result.chargedCount >= 0 && result.chargedCount <= count) {
      chargedCount = result.chargedCount;
      if (chargedCount === count) state = 'charged';
      else if (chargedCount === 0) state = 'not_charged';
    }
  } catch {
    // Never retry a charge here.
  }
  try {
    await io.write('BILLING', { ...receipt, state, chargedCount });
  } catch {
    // Durable pending marker remains. Do not turn a completed delivery into a retry.
    state = 'unresolved';
  }
  return { state, chargedCount };
}
