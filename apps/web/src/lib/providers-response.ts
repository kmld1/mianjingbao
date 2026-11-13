export type ProvidersResponseKind =
  | "auth_required"
  | "not_configured"
  | "ok"
  | "error";

/**
 * Settings AI 分区的 providers 响应分类：401/403 是鉴权问题，
 * 禁止映射为「AI 服务尚未配置」（AI 配置可能已存在，只是当前会话无权读取）。
 */
export function classifyProvidersResponse(
  status: number,
  body: { success?: boolean; data?: { providers?: unknown } } | null
): ProvidersResponseKind {
  if (status === 401 || status === 403) return "auth_required";
  if (!body?.success || !body?.data) return "error";
  return Array.isArray(body.data.providers) && body.data.providers.length > 0 ? "ok" : "not_configured";
}
