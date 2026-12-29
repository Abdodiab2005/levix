// Tiny, self-contained PDFs with distinct page widths so a test can verify order.
// No tracked binary samples or extra test dependency.
export async function pdf(pages = 1, width = 300) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " +
      pages +
      " /Kids [" +
      Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ") +
      "] >>",
    ...Array.from(
      { length: pages },
      (_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width + i} 500] /Resources << >> >>`,
    ),
  ];
  let data = "%PDF-1.4\n";
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(data.length).padStart(10, "0")} 00000 n \n`);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = data.length;
  const count = objects.length + 1;
  data += `xref\n0 ${count}\n0000000000 65535 f \n${offsets.join("")}`;
  data += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(data);
}
