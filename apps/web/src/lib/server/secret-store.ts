import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IV_BYTES = 12;
const KEY_BYTES = 32;
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export class SecretKeyMissingError extends Error {
  constructor(keyPath: string) {
    super(`密钥文件缺失：${keyPath}。请先运行 npm run setup，或设置 MIANJINGBAO_SECRET_KEY_FILE 指向密钥文件。`);
    this.name = "SecretKeyMissingError";
  }
}

export function getSecretKeyPath(): string {
  const dataDir = process.env.MIANJINGBAO_DATA_DIR?.trim();
  return process.env.MIANJINGBAO_SECRET_KEY_FILE || path.join(/* turbopackIgnore: true */ dataDir ? path.resolve(APP_DIR, dataDir) : path.join(APP_DIR, "data"), "secrets.key");
}

function loadKey(): Buffer {
  const keyPath = getSecretKeyPath();
  if (!fs.existsSync(/* turbopackIgnore: true */ keyPath)) {
    throw new SecretKeyMissingError(keyPath);
  }
  const raw = fs.readFileSync(/* turbopackIgnore: true */ keyPath);
  if (raw.length < KEY_BYTES) {
    throw new SecretKeyMissingError(keyPath);
  }
  return raw.subarray(0, KEY_BYTES);
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", loadKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64")}.${tag.toString("base64")}.${ciphertext.toString("base64")}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("invalid_secret_payload");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(parts[1], "base64"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64")), decipher.final()]).toString("utf8");
}

export function maskSecret(value: string): string {
  if (!value || value.length < 8) return "***";
  const middle = Math.min(value.length - 7, 8);
  return `${value.slice(0, 3)}${"*".repeat(middle)}${value.slice(-4)}`;
}
