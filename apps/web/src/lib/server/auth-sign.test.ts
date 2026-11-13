import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AUTH_SECRET_MISSING_MESSAGE,
  AuthSecretMissingError,
  getAuthSecret,
  signToken,
  verifyToken,
} from "./auth-sign";

const VALID_SECRET = "a".repeat(64);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAuthSecret", () => {
  test("throws when AUTH_SECRET missing in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("SESSION_SECRET", "");
    expect(() => getAuthSecret()).toThrow(AuthSecretMissingError);
    expect(() => getAuthSecret()).toThrow(AUTH_SECRET_MISSING_MESSAGE);
  });

  test("throws when AUTH_SECRET shorter than 32 chars in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "short-secret");
    vi.stubEnv("SESSION_SECRET", "");
    expect(() => getAuthSecret()).toThrow(AuthSecretMissingError);
  });

  test("returns the secret when valid", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", VALID_SECRET);
    expect(getAuthSecret()).toBe(VALID_SECRET);
  });

  test("falls back to SESSION_SECRET when AUTH_SECRET missing", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("SESSION_SECRET", VALID_SECRET);
    expect(getAuthSecret()).toBe(VALID_SECRET);
  });

  test("uses dev fallback in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("SESSION_SECRET", "");
    expect(getAuthSecret()).toBe("dev-session-secret");
  });
});

describe("signToken / verifyToken purpose isolation", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", VALID_SECRET);
  });

  test("round-trips payload for every purpose", async () => {
    for (const purpose of ["user", "admin", "setup", "anon"] as const) {
      const token = await signToken(purpose, "payload-123");
      expect(await verifyToken(token, purpose)).toBe("payload-123");
    }
  });

  test("user token fails admin verification", async () => {
    const token = await signToken("user", "payload");
    expect(await verifyToken(token, "admin")).toBeNull();
  });

  test("admin token fails user verification", async () => {
    const token = await signToken("admin", "payload");
    expect(await verifyToken(token, "user")).toBeNull();
  });

  test("tampered purpose is rejected", async () => {
    const token = await signToken("user", "payload");
    const tampered = `admin${token.slice(4)}`;
    expect(await verifyToken(tampered, "admin")).toBeNull();
    expect(await verifyToken(tampered, "user")).toBeNull();
  });

  test("empty signature is rejected", async () => {
    expect(await verifyToken("user.payload.", "user")).toBeNull();
  });

  test("tampered signature is rejected", async () => {
    const token = await signToken("user", "payload");
    const [purpose, payload, sig] = token.split(".");
    const flipped = `${purpose}.${payload}.${"0".repeat(sig.length)}`;
    expect(await verifyToken(flipped, "user")).toBeNull();
  });

  test("malformed token is rejected", async () => {
    expect(await verifyToken("not-a-token", "user")).toBeNull();
    expect(await verifyToken(null, "user")).toBeNull();
    expect(await verifyToken(undefined, "user")).toBeNull();
  });
});
