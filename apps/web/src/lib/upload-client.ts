import { MAX_UPLOAD_BYTES, UPLOAD_MESSAGES, getFileExtension } from "@/lib/upload-constants";
import type { ApiResponse } from "@/lib/api-contract";

export type ClientParsedUpload = {
  text: string;
  filename: string;
  chars: number;
  extension: string;
};

export async function parseUploadFile(file: File): Promise<ClientParsedUpload> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(UPLOAD_MESSAGES.tooLarge);
  }

  const extension = getFileExtension(file.name);
  if (extension === ".doc") {
    throw new Error(UPLOAD_MESSAGES.docUnsupported);
  }

  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch("/api/parse-upload", {
    method: "POST",
    body: formData,
  });
  const result = (await response.json()) as ApiResponse<ClientParsedUpload>;

  if (!response.ok || !result.success || !result.data) {
    throw new Error(result.error || UPLOAD_MESSAGES.readFailed);
  }

  return result.data;
}
