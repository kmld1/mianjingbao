"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html style={{ colorScheme: "light dark" }}>
      <body>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "100vh", padding: "1rem", textAlign: "center", fontFamily: "system-ui, sans-serif", background: "Canvas", color: "CanvasText" }}>
          <div style={{ width: "48px", height: "48px", borderRadius: "50%", background: "rgba(239,68,68,0.1)", display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "1rem" }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
            </svg>
          </div>
          <h2 style={{ fontSize: "1rem", fontWeight: "bold", marginBottom: "0.5rem" }}>服务异常</h2>
          <p style={{ color: "GrayText", marginBottom: "1.5rem", fontSize: "0.75rem", maxWidth: "280px" }}>{error.message || "发生了未知错误"}</p>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Root error recovery must work without the Next router. */}
            <a
              href="/"
              style={{ padding: "0.375rem 1rem", borderRadius: "0.75rem", backgroundColor: "transparent", color: "CanvasText", border: "1px solid ButtonBorder", cursor: "pointer", fontSize: "0.75rem", textDecoration: "none" }}
            >
              首页
            </a>
            <button
              onClick={reset}
              style={{ padding: "0.375rem 1rem", borderRadius: "0.75rem", backgroundColor: "Highlight", color: "HighlightText", border: "none", cursor: "pointer", fontSize: "0.75rem" }}
            >
              重试
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
