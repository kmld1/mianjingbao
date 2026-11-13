import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { secureCompare, signToken, verifyToken } from "@/lib/server/auth-sign";
import { isSessionRevoked } from "@/lib/server/session-service";
import { getAppConfig, setAppConfig } from "@/lib/server/config-service";

const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const ANON_COOKIE_NAME = "mianjingbao_anon";

export function parseCookie(header: string, name: string) {
  const match = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export async function createSessionToken(userId: string) {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS;
  return signToken("user", `${userId}.${expiresAt}.${crypto.randomUUID()}`);
}

export async function verifySessionToken(token?: string | null) {
  if (!token) return null;
  const payload = await verifyToken(token, "user");
  if (!payload) return null;
  const parts = payload.split(".");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const [userId, expiresAt, nonce] = parts;
  const expiryMs = Number(expiresAt) * 1000;
  if (!userId || nonce === "" || !Number.isFinite(expiryMs) || expiryMs <= Date.now()) return null;
  return userId;
}

export async function verifyAnonToken(token?: string | null) {
  if (!token) return null;
  const payload = await verifyToken(token, "anon");
  if (!payload) return null;
  const parts = payload.split(".");
  if (parts.length !== 2) return null;
  const [anonId, expiresAt] = parts;
  if (!anonId || !expiresAt || Number(expiresAt) * 1000 < Date.now()) return null;
  if (!anonId.startsWith("anon_")) return null;
  return anonId;
}

export async function ensureUser(userId: string, data?: { name?: string; email?: string; meta?: Record<string, unknown> }) {
  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (existing) return existing;
  return prisma.user.create({
    data: {
      id: userId,
      name: data?.name || "Anonymous User",
      email: data?.email,
      meta: JSON.stringify(data?.meta || {}),
    },
  });
}

export class AuthRequiredError extends Error {
  constructor() {
    super("auth_required");
    this.name = "AuthRequiredError";
  }
}

/**
 * Phase 4：身份唯一事实源。有效 Local Owner session（purpose=user、
 * 未吊销）才返回 userId；无 session 一律抛 AuthRequiredError（401）。
 * 不再存在匿名自动建号的正常业务路径。
 */
export async function getRequestUserId(request: Request): Promise<string> {
  // 桌面模式：进程凭证由 Electron 主进程注入，身份固定为持久化的本地所有者。
  // 不读取客户端 user id，也不在请求内创建用户。
  if (process.env.MIANJINGBAO_DESKTOP_MODE === "1") {
    const expected = process.env.MIANJINGBAO_DESKTOP_TOKEN ?? "";
    const provided = request.headers.get("x-mianjingbao-desktop-token") ?? "";
    if (!expected || !(await secureCompare(provided, expected))) {
      throw new AuthRequiredError();
    }
    const ownerId = await getAppConfig<string | null>("system.localUser", null);
    if (!ownerId) throw new AuthRequiredError();
    const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
    if (!owner) throw new AuthRequiredError();
    return ownerId;
  }

  // 贡献者本地调试入口：开发模式固定使用唯一的本地所有者，不引入登录页。
  if (process.env.NODE_ENV === "development") {
    const ownerId = await getAppConfig<string | null>("system.localUser", null);
    if (ownerId) {
      const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { id: true } });
      if (owner) return ownerId;
    }
    const devOwnerId = "dev_local_owner";
    await prisma.user.upsert({
      where: { id: devOwnerId },
      update: {},
      create: { id: devOwnerId, name: "本机用户", email: "local@mianjingbao.local", meta: JSON.stringify({ localOwner: true, development: true }) },
    });
    await setAppConfig("system.localUser", devOwnerId, "system");
    return devOwnerId;
  }

  const cookieHeader = request.headers.get("cookie") || "";
  const cookieToken = parseCookie(cookieHeader, "mianjingbao_session");
  const sessionUserId = await verifySessionToken(cookieToken);
  if (sessionUserId && !(cookieToken && (await isSessionRevoked(cookieToken)))) {
    await ensureUser(sessionUserId);
    return sessionUserId;
  }
  // 测试环境保留匿名回退作为测试缝；生产/dev 一律 401（生产行为由
  // get-request-user-id.test.ts 中 NODE_ENV=production 的用例断言）
  if (process.env.NODE_ENV === "test") {
    const anonCookieToken = parseCookie(cookieHeader, ANON_COOKIE_NAME);
    const anonUserId = await verifyAnonToken(anonCookieToken);
    if (anonUserId) {
      await ensureUser(anonUserId, { name: "Anonymous User", meta: { anonymous: true } });
      return anonUserId;
    }
    const newAnonId = `anon_${crypto.randomBytes(16).toString("hex")}`;
    await ensureUser(newAnonId, { name: "Anonymous User", meta: { anonymous: true } });
    return newAnonId;
  }
  throw new AuthRequiredError();
}

/** 供设置等本机页面使用：无身份时返回 null，由调用方映射 401。 */
export async function getRequestUserIdOrNull(request: Request): Promise<string | null> {
  try {
    return await getRequestUserId(request);
  } catch (err) {
    if (err instanceof AuthRequiredError) return null;
    throw err;
  }
}
