// Deterministic one-font PDFs for the free example and offline fixtures.
export function makePdf(pages) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' +
      pages.map((_, i) => (4 + 2 * i) + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const text of pages) {
    if (text !== null && !/^[\x20-\x7e]*$/.test(text)) throw new Error('Use printable ASCII');
    const stream = text === null
      ? 'q 25 0 0 25 72 700 cm BI /W 1 /H 1 /BPC 8 /CS /G ID X EI Q'
      : 'BT /F1 12 Tf 72 700 Td (' + text.replace(/[\\()]/g, '\\$&') + ') Tj ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
      '/Resources << /Font << /F1 3 0 R >> >> /Contents ' + (objects.length + 2) + ' 0 R >>');
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
  }
  let data = '%PDF-1.4\n';
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    xref += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(data + xref + 'trailer\n<< /Size ' + (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF\n', 'ascii');
}
