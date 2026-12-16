// PDF.js can silently repair corrupt tables and return empty text for a
// dangling /Contents. Cross-check ordinary, single-revision xref tables before
// accepting such a result. PDF.js handles streams, hybrids and revisions.
function check(condition) {
  if (!condition) throw new Error('Corrupt PDF structure');
}

export function checkClassicTable(data, offset) {
  if (!data.startsWith('xref', offset)) return;
  const trailer = data.indexOf('trailer', offset);
  check(trailer !== -1);
  if (/\/(?:Prev|XRefStm)\b/.test(data.slice(trailer))) return;

  const entries = [];
  const references = new Set();
  const section = /\s*(\d{1,10})\s+(\d{1,10})\s+/y;
  const line = /(\d{10})\s+(\d{5})\s+([nf])\s+/y;
  let cursor = offset + 4;
  while (cursor < trailer) {
    section.lastIndex = cursor;
    const header = section.exec(data);
    check(header);
    cursor = section.lastIndex;
    for (let i = 0; i < Number(header[2]); i++) {
      line.lastIndex = cursor;
      const entry = line.exec(data);
      check(entry);
      cursor = line.lastIndex;
      if (entry[3] === 'f') continue;
      const start = Number(entry[1]);
      const id = Number(header[1]) + i;
      const generation = Number(entry[2]);
      const obj = /^(\d+)\s+(\d+)\s+obj\b/.exec(data.slice(start, start + 64));
      check(start < offset && obj && Number(obj[1]) === id && Number(obj[2]) === generation);
      entries.push({ start, body: start + obj[0].length });
      references.add(id + ' ' + generation);
    }
  }
  check(cursor === trailer && entries.length);
  entries.sort((a, b) => a.start - b.start);
  let pageCount;
  for (const [i, entry] of entries.entries()) {
    const body = data.slice(entry.body, entries[i + 1]?.start ?? offset);
    check(/\bendobj\b/.test(body));
    const stream = /\bstream(?:\r\n?|\n)/.exec(body);
    if (stream) {
      const length = /\/Length\s+(\d+)\b(?!\s+\d+\s+R\b)/.exec(body.slice(0, stream.index));
      if (length) {
        const end = stream.index + stream[0].length + Number(length[1]);
        check(/^(?:\r\n?|\n)?endstream\b/.test(body.slice(end, end + 15)));
      }
      continue;
    }
    if (/\/Type\s*\/Pages\b/.test(body) && !/\/Parent\b/.test(body)) {
      const count = /\/Count\s+(\d+)\b(?!\s+\d+\s+R\b)/.exec(body);
      if (count) pageCount = Number(count[1]);
    }
    if (/\/Type\s*\/Page\b/.test(body)) {
      const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R\b)/.exec(body);
      if (!contents) continue;
      for (const [, id, generation] of contents[1].matchAll(/(\d{1,10})\s+(\d{1,5})\s+R\b/g)) {
        check(references.has(Number(id) + ' ' + Number(generation)));
      }
    }
  }
  return pageCount;
}
