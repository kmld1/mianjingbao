import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import { parsePdf } from "./upload-parser";

const require = createRequire(import.meta.url);

function buildPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 120 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

describe("PDF import", () => {
  test("extracts text with the patched PDF.js parser", async () => {
    const text = await parsePdf(buildPdf("Hello PDF"));
    expect(text).toContain("Hello PDF");
  });

  test("ships the Mozilla-fixed PDF.js version", () => {
    const pdfjs = require("pdfjs-dist/package.json") as { version: string };
    expect(pdfjs.version).toBe("5.4.296");
  });
});