/**
 * 自托管 cookie 策略：
 * - HTTPS（含 reverse proxy 设置 x-forwarded-proto=https）→ Secure
 * - HTTP（localhost / LAN）→ 不设 Secure：浏览器本身拒绝 Secure over http，
 *   若按 NODE_ENV=production 一律加 Secure，本地生产模式将完全无法登录。
 * LAN HTTP 的安全提示由 health/UI 层负责，不在 cookie 层禁止可用性。
 */
export function shouldUseSecureCookie(request?: Request): boolean {
  const forwarded = request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwarded === "https") return true;
  if (forwarded === "http") return false;
  const url = request?.url;
  return url ? new URL(url).protocol === "https:" : false;
}
