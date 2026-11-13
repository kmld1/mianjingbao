export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initRuntimeLock } = await import("@/lib/server/runtime-lock");
    initRuntimeLock();
  }
}
