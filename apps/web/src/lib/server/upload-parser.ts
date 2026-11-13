import { createRequire } from "node:module";
import { decode as iconvDecode } from "iconv-lite";
import { MAX_UPLOAD_BYTES, SUPPORTED_UPLOAD_EXTENSIONS, UPLOAD_MESSAGES, getFileExtension, sanitizeFilename } from "@/lib/upload-constants";

export type ParsedUploadFile = {
  text: string;
  filename: string;
  chars: number;
  extension: string;
};

export class UploadParseError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "UploadParseError";
    this.status = status;
  }
}

const MIME_BY_EXTENSION: Record<string, string[]> = {
  ".txt": ["", "text/plain", "application/octet-stream"],
  ".md": ["", "text/markdown", "text/plain", "application/octet-stream"],
  ".docx": ["", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "application/octet-stream"],
  ".pdf": ["", "application/pdf", "application/octet-stream"],
};

type PdfParser = {
  getText(): Promise<{ text: string }>;
  destroy(): Promise<void>;
};
type PdfParserModule = {
  PDFParse: new (options: { data: Buffer }) => PdfParser;
};

const requireNodeModule = createRequire(import.meta.url);

export function validateUploadFile(file: File) {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new UploadParseError(UPLOAD_MESSAGES.tooLarge, 413);
  }

  const extension = getFileExtension(file.name);
  if (extension === ".doc") {
    throw new UploadParseError(UPLOAD_MESSAGES.docUnsupported);
  }
  if (!SUPPORTED_UPLOAD_EXTENSIONS.includes(extension as (typeof SUPPORTED_UPLOAD_EXTENSIONS)[number])) {
    throw new UploadParseError(UPLOAD_MESSAGES.unsupported);
  }

  const allowedMimes = MIME_BY_EXTENSION[extension] ?? [];
  if (file.type && !allowedMimes.includes(file.type)) {
    throw new UploadParseError(UPLOAD_MESSAGES.unsupported);
  }

  return extension;
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function stripBom(text: string) {
  return text.replace(/^\uFEFF/, "");
}

function hasUtf8Bom(buffer: Buffer) {
  return buffer.length >= 3 && buffer[0] === UTF8_BOM[0] && buffer[1] === UTF8_BOM[1] && buffer[2] === UTF8_BOM[2];
}

function looksLikeGarbledUtf8(text: string) {
  const replacementChar = "\uFFFD";
  if (text.includes(replacementChar)) return true;
  let garbledCount = 0;
  for (let i = 0; i < Math.min(text.length, 400); i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x2500 && code <= 0x2e7f) garbledCount++;
    if (code >= 0x3400 && code <= 0x4dbf) continue;
    if (code >= 0x4e00 && code <= 0x9fff) continue;
    if (code >= 0xe000 && code <= 0xf8ff) garbledCount++;
  }
  return garbledCount > 3;
}

export function parseTxt(buffer: Buffer) {
  if (hasUtf8Bom(buffer)) {
    return stripBom(buffer.toString("utf8")).trim();
  }
  const utf8Text = buffer.toString("utf8");
  if (!looksLikeGarbledUtf8(utf8Text)) {
    return stripBom(utf8Text).trim();
  }
  const gbkText = stripBom(iconvDecode(buffer, "gb18030")).trim();
  if (gbkText && !looksLikeGarbledUtf8(gbkText)) {
    return gbkText;
  }
  return stripBom(utf8Text).trim();
}

export function parseMarkdown(buffer: Buffer) {
  return parseTxt(buffer);
}

export async function parseDocx(buffer: Buffer) {
  // DOCX 解析器只在真正上传 Word 文件时加载，避免拖慢服务启动。
  const { default: mammoth } = await import("mammoth");
  const result = await mammoth.extractRawText({ buffer });
  return result.value.trim();
}

export async function parsePdf(buffer: Buffer) {
  const { PDFParse } = requireNodeModule("pdf-parse") as PdfParserModule;
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return result.text.trim();
  } finally {
    await parser.destroy().catch(() => {});
  }
}

export async function parseUploadedFile(file: File): Promise<ParsedUploadFile> {
  const extension = validateUploadFile(file);
  const buffer = Buffer.from(await file.arrayBuffer());

  let text = "";
  if (extension === ".txt") text = parseTxt(buffer);
  if (extension === ".md") text = parseMarkdown(buffer);
  if (extension === ".docx") text = await parseDocx(buffer);
  if (extension === ".pdf") text = await parsePdf(buffer);

  if (!text) {
    throw new UploadParseError(extension === ".pdf" ? UPLOAD_MESSAGES.scannedPdf : UPLOAD_MESSAGES.empty);
  }

  return {
    text,
    filename: sanitizeFilename(file.name),
    chars: text.length,
    extension,
  };
}
