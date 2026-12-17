# PDF Text Extractor — Page Changes & Hashes

Find the pages that need reindexing when a manual changes. On the first run you get one row per page. On later runs you can request just the additions, edits and removals. Each delivery includes a complete list of current page hashes for next time.

## Try it for $0

Leave **Run mode** on the two-page demo and click **Start**. The sample manual changes its review interval on page 2. The dataset shows one row with `pageNumber: 2` and `changeType: "changed"`. Open **Key-value store → OUTPUT** to see both current page hashes in `nextBaseline`. The demo ignores all other inputs.

## Compare your own PDFs

1. Select **Use my PDFs** and confirm you own or license the documents, have approval to process them and have excluded personal and confidential data.
2. Enter `documents` as a JSON array. Replace the placeholder with the complete standard base64 string, without a data prefix or line breaks.

   ```json
   [{ "documentId": "manual_en", "pdfBase64": "<base64 of the entire PDF>" }]
   ```

3. Choose **All pages** and keep **Preview only** on. Start the run. Check `OUTPUT.summary` for file and page counts and `maximumEventCostUsd`. Preview validates the batch for $0 and returns no text or hashes.
4. Turn **Preview only** off and run again to get the pages. Turn **Include page text** off if you only need hashes and metadata.
5. For the next revision, keep the same document IDs, replace the PDF bytes and select **Only added, changed or removed pages**. Paste the entire previous `OUTPUT.nextBaseline` array into `baseline`. Save the new array even when there are no changes.

Use 1–10 distinct PDFs, up to 4 MiB decoded in total, 100 pages per file and 250 pages per batch. IDs must be unique and contain 1–64 letters (A–Z or a–z), digits, underscores or hyphens. Expanded text is limited to 1 MiB per page and 8 MiB per batch. Each prior manifest must include every page from 1 through the last page, once per ID, with `documentId`, `pageNumber`, `textSha256` and `normalizationVersion` set to `nfc-lf-v1`.

## Read the results

The dataset lists `initial`, `added`, `changed` or `removed` pages. Unchanged pages are omitted. Rows identify the document, its current file SHA-256 and the page number. They include the prior and current text SHA-256 when available, a character count, the normalization version and optional text. Removed pages have no text, a null current hash and a zero character count.

Compares by 1-based page position; inserting a page can shift later page matches. An empty text page is not proof of deletion.

## Pricing

**$0.003 per distinct PDF with delivered results.** A file with 25 changed pages costs the same as a file with one change. An unchanged file costs $0. Hash-only delivery has the same price. The Actor requests only `pdf-delta-delivered` events. Check Apify for any platform start fee or plan discount.

Demos and previews cost $0. A bad file or baseline rejects the entire batch before delivery. A failed write, insufficient budget or interruption before billing triggers no charge. The Actor verifies the dataset and receipt before requesting payment for the batch. If confirmation is lost, it makes no second charge attempt. Check the run's billing record to resolve the original request.

## FAQ

**Can I submit a scan, password or URL?** No. Submit PDF bytes with embedded text. There is no OCR or external lookup. Encrypted, unreadable and entirely image-only files are rejected. Each file has 20 seconds to parse. If one times out, the whole batch stops before delivery. The Actor does not execute PDF actions or log page text.

**Why did a visually different page stay unchanged?** The comparison hashes extracted UTF-8 text after Unicode NFC normalization and conversion of line endings to LF. Styling, images and file metadata can change without changing the text. Text order can differ from the visual layout, especially in multi-column documents.

**Can I use just the changed dataset rows as my next baseline?** No. Use `OUTPUT.nextBaseline`, which also includes unchanged pages. Keep the complete array. A missing final page in a supplied baseline cannot be distinguished from a shorter original document.
