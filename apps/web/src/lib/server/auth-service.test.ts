import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { signToken } from "./auth-sign";
import { createSessionToken, verifyAnonToken, verifySessionToken } from "./auth-service";

const VALID_SECRET = "b".repeat(64);

describe("session tokens", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("round-trips a valid session token", async () => {
    const token = await createSessionToken("user_123");
    expect(await verifySessionToken(token)).toBe("user_123");
  });

  test("rejects expired session token", async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const token = await signToken("user", `user_123.${past}`);
    expect(await verifySessionToken(token)).toBeNull();
  });

  test("rejects tampered session token", async () => {
    const token = await createSessionToken("user_123");
    const signatureStart = token.lastIndexOf(".") + 1;
    const replacement = token[signatureStart] === "f" ? "e" : "f";
    const tampered = `${token.slice(0, signatureStart)}${replacement}${token.slice(signatureStart + 1)}`;
    expect(await verifySessionToken(tampered)).toBeNull();
  });

  test("rejects empty-signature forged token", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect(await verifySessionToken(`user.user_123.${future}.`)).toBeNull();
  });

  test("rejects user-purpose token with admin-purpose prefix payload mismatch", async () => {
    const token = await createSessionToken("user_123");
    const swapped = `admin.${token.slice("user.".length)}`;
    expect(await verifySessionToken(swapped)).toBeNull();
  });
});

describe("anon tokens", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("verifies a valid anon token", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const token = await signToken("anon", `anon_abc123.${future}`);
    expect(await verifyAnonToken(token)).toBe("anon_abc123");
  });

  test("rejects anon token without anon_ prefix", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const token = await signToken("anon", `notanon.${future}`);
    expect(await verifyAnonToken(token)).toBeNull();
  });

  test("rejects session-purpose token in anon verifier", async () => {
    const token = await createSessionToken("anon_abc123");
    expect(await verifyAnonToken(token)).toBeNull();
  });
});
