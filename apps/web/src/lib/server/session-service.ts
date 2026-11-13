import crypto from "node:crypto";
import { prisma } from "../prisma";

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** 查询会话是否已被吊销（非热路径；失败按未吊销处理，保持无状态验证优先）。 */
export async function isSessionRevoked(token: string): Promise<boolean> {
  try {
    const row = await prisma.session.findFirst({
      where: { tokenHash: hashToken(token) },
      select: { revokedAt: true },
    });
    return row ? row.revokedAt !== null : false;
  } catch {
    return false;
  }
}
