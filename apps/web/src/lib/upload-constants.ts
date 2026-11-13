export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const UPLOAD_ACCEPT = ".txt,.md,.docx,.pdf";

export const SUPPORTED_UPLOAD_EXTENSIONS = [".txt", ".md", ".docx", ".pdf"] as const;

export const UPLOAD_MESSAGES = {
  docUnsupported: "暂不支持 .doc 老格式，请另存为 .docx 或 PDF 后上传。",
  unsupported: "暂不支持该格式，请上传 PDF、DOCX 或 TXT。",
  tooLarge: "文件过大，请压缩后重试，或直接复制文本粘贴。",
  empty: "未识别到可读取文本，请复制文字粘贴后继续。",
  scannedPdf: "未识别到可复制文本，请复制文字粘贴，或上传可选中文本的 PDF。",
  readFailed: "文件读取失败，请复制文本粘贴后继续。",
} as const;

export function getFileExtension(filename: string) {
  const dotIndex = filename.lastIndexOf(".");
  return dotIndex >= 0 ? filename.slice(dotIndex).toLowerCase() : "";
}

export function sanitizeFilename(filename: string) {
  return filename.replace(/[^\w\u4e00-\u9fa5.\-()\s]/g, "").slice(0, 160) || "uploaded-file";
}
