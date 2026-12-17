import { Actor } from 'apify';
import { InputError } from './core.mjs';
import { budgetAllows, EVENT, hasRowFee, runBatch } from './billing.mjs';
import { parsePdf } from './pdfjs.mjs';

await Actor.main(async () => {
  let stopped = false;
  const stop = () => { stopped = true; };
  Actor.on('aborting', stop);
  Actor.on('migrating', stop);
  process.once('SIGTERM', stop);
  try {
    const input = await Actor.getValue(process.env.ACTOR_INPUT_KEY || 'INPUT');
    const result = await runBatch(input ?? {}, parsePdf, {
      runId: Actor.configuration.actorRunId,
      aborted: () => stopped,
      read: key => Actor.getValue(key),
      write: (key, value) => Actor.setValue(key, value),
      push: rows => Actor.pushData(rows),
      readRows: (offset, limit) => Actor.apifyClient.dataset(Actor.configuration.defaultDatasetId)
        .listItems({ offset, limit }),
      claim: async key => {
        // Already handled, no consumer. This is an atomic storage marker only.
        const queue = Actor.apifyClient.requestQueue(Actor.configuration.defaultRequestQueueId);
        const marker = await queue.addRequest({
          uniqueKey: key, url: 'https://delivery.invalid/' + key, handledAt: new Date(),
        });
        return marker.wasAlreadyPresent === false;
      },
      hasRowFee: () => Actor.isAtHome() && hasRowFee(Actor.getChargingManager().getPricingInfo().perEventPrices),
      canCharge: count => {
        if (!Actor.isAtHome()) return false;
        const manager = Actor.getChargingManager();
        return budgetAllows(manager.getPricingInfo(), manager.calculateMaxEventChargeCountWithinLimit(EVENT), count);
      },
      charge: event => Actor.charge(event),
    });
    if (result.state === 'unresolved') console.warn('Billing acknowledgement unresolved. Do not retry.');
  } catch (error) {
    // Never forward third-party exception bodies, input values, or PDF text.
    throw new Error(error instanceof InputError ? error.message : 'Delivery could not be verified. No charge attempted.');
  } finally {
    process.off('SIGTERM', stop);
  }
});
