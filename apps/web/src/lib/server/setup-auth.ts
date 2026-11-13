import { errorResponse } from "@/lib/api-contract";
import { getRequestUserIdOrNull } from "@/lib/server/auth-service";
/** 设置仅向经过身份校验的本地所有者开放。 */
export async function guardLocalSettingsMutation(request: Request): Promise<Response | null> {
  const userId = await getRequestUserIdOrNull(request);
  if (userId && !userId.startsWith("anon_")) return null;

  return Response.json(errorResponse("unauthorized", "unauthorized"), { status: 401 });
}
