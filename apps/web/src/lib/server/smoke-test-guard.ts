export function isSmokeTestRequest(request: Request): boolean {
  const secret = process.env.SMOKE_TEST_SECRET || process.env.ADMIN_SECRET;
  if (!secret) return false;
  const header = request.headers.get("x-smoke-test-secret");
  if (!header) return false;
  return header === secret;
}
