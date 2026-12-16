# PDF Text Extractor — Page Changes & Hashes

A batch Apify Actor for comparing the embedded text of PDFs by page position. The [Store guide](.actor/README.md) covers the free example, pricing, limits, output fields and baseline handoff.

## Development

Use Node 22.15 or newer. Run `node --test` without installing dependencies. This suite creates small PDFs with real page objects, streams and cross-reference tables. Its parser recognizes only those fixtures and verifies them by rebuilding the file. Production always uses PDF.js, including for the demo. Parser errors never select the fixture reader.

With the pinned dependencies installed, run `npm run test:integration` to exercise PDF.js on the example, revisions, compressed content, images and corrupted files. CI also builds the image with `npm ci` and starts the Actor with networking disabled. No input selects the demo.

- [core.mjs](src/core.mjs) validates the batch and compares normalized text. The parser receives bytes, a page ceiling and a text budget. It must return all pages in order or throw.
- [pdfjs.mjs](src/pdfjs.mjs) uses only PDF.js text extraction and bundled font data. [structure.mjs](src/structure.mjs) checks common cross-reference defects that PDF.js might repair silently in ordinary single-revision tables. PDF.js handles cross-reference streams, hybrid files and incremental updates. This is not a general PDF conformance checker. A structurally valid text layer may still misrepresent the visible page.
- [billing.mjs](src/billing.mjs) checks the price and budget, claims a paid run, writes the pages and `OUTPUT`, reads both back, reserves the event quantity in `BILLING`, rechecks the budget, then requests one charge with that quantity. The summary's billable count indicates eligibility. The platform ledger determines actual charges.
- [main.mjs](src/main.mjs) binds storage and billing to Apify. A handled unique-key marker in the default request queue serializes paid attempts. No URL is visited. Keep the run's stores and queue intact. A partial write can leave incomplete data. Discard results from failed runs. A run that already claimed delivery cannot append or charge again. A new run ID is a separate purchase.

## Release checks

Connect the private batch Actor `m1vj~pdf-page-changes`, version `1.0`, to the root of `M1Vj/pdf-page-changes-actor` on `main`. Leave Standby and automatic latest builds off. With a scoped `APIFY_TOKEN` configured, the deployment workflow checks for successful main CI, builds under staging and verifies the commit and image digest before promoting that exact build. Without the secret, deployment skips. It does not configure pricing or publish the Store listing.

Before enabling paid delivery, verify the platform input size, storage limits, costs, default queue permissions, zero startup and automatic row fees, event price and available budget on the configured Actor. Exercise restart, interrupted writes, exhausted budget and uncertain charge acknowledgement. A single quantity request reduces partial-batch risk. Platform acceptance and storage writes cannot form one local transaction. Reconcile pending, partial or unresolved acknowledgements against the run ledger without replaying the request. Leave paid delivery off if these guarantees cannot be established.

For rollback, disable the deployment workflow and restore the previous verified build as latest. For the initial candidate, keep the Actor private and builds disabled until the release checks pass.

[MIT license](LICENSE)
