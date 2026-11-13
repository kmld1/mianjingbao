"use client";

import { createContext, useContext, useEffect, useState, useRef, useSyncExternalStore } from "react";

interface NetworkContextValue {
  isOnline: boolean;
  wasOffline: boolean;
  serviceStatus: "ok" | "degraded" | "down" | "unknown";
}

const NetworkContext = createContext<NetworkContextValue>({
  isOnline: true,
  wasOffline: false,
  serviceStatus: "unknown",
});

export function useNetwork() {
  return useContext(NetworkContext);
}

const subscribeOnline = (callback: () => void) => {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
};

const getSnapshotOnline = () => navigator.onLine;
const getServerSnapshotOnline = () => true;

const emptySubscribe = () => () => {};
const getSnapshotMounted = () => true;
const getServerSnapshotMounted = () => false;

export function NetworkProvider({ children }: { children: React.ReactNode }) {
  const isOnline = useSyncExternalStore(subscribeOnline, getSnapshotOnline, getServerSnapshotOnline);
  const mounted = useSyncExternalStore(emptySubscribe, getSnapshotMounted, getServerSnapshotMounted);
  const [wasOffline, setWasOffline] = useState(false);
  const [serviceStatus, setServiceStatus] = useState<"ok" | "degraded" | "down" | "unknown">("unknown");
  const wasOfflineRef = useRef(false);
  const failCountRef = useRef(0);
  const consecutiveOkRef = useRef(0);
  const prevOnlineRef = useRef(true);

  useEffect(() => {
    if (!mounted) return;
    if (!isOnline && prevOnlineRef.current) {
      wasOfflineRef.current = true;
    }
    if (isOnline && !prevOnlineRef.current && wasOfflineRef.current) {
      setWasOffline(true);
      wasOfflineRef.current = false;
      setTimeout(() => setWasOffline(false), 3000);
    }
    prevOnlineRef.current = isOnline;
  }, [isOnline, mounted]);

  useEffect(() => {
    if (!mounted) return;
    let stopped = false;
    let loading = false;
    let controller: AbortController | undefined;

    const checkHealth = async () => {
      if (stopped || loading || document.visibilityState === "hidden") return;
      loading = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 10_000);
      try {
        const res = await fetch("/api/health", { cache: "no-store", signal: controller.signal });
        if (stopped) return;
        const contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) {
          failCountRef.current++;
          consecutiveOkRef.current = 0;
          if (failCountRef.current >= 3) setServiceStatus("degraded");
          return;
        }
        const data = await res.json();
        if (stopped) return;
        if (res.ok && data.success !== false && data.data?.status !== "error") {
          failCountRef.current = 0;
          consecutiveOkRef.current++;
          if (consecutiveOkRef.current >= 1) setServiceStatus("ok");
        } else {
          failCountRef.current++;
          consecutiveOkRef.current = 0;
          if (failCountRef.current >= 3) setServiceStatus("degraded");
        }
      } catch {
        if (stopped || !navigator.onLine) return;
        failCountRef.current++;
        consecutiveOkRef.current = 0;
        if (failCountRef.current >= 3) setServiceStatus("down");
      } finally {
        clearTimeout(timeout);
        loading = false;
      }
    };

    const timer = setInterval(checkHealth, 30000);
    const initialTimer = setTimeout(checkHealth, 2000);
    document.addEventListener("visibilitychange", checkHealth);

    return () => {
      stopped = true;
      controller?.abort();
      clearInterval(timer);
      clearTimeout(initialTimer);
      document.removeEventListener("visibilitychange", checkHealth);
    };
  }, [mounted]);

  const showOffline = mounted && !isOnline;
  const showDegraded = mounted && isOnline && (serviceStatus === "degraded" || serviceStatus === "down");

  return (
    <NetworkContext.Provider value={{ isOnline, wasOffline, serviceStatus }}>
      {children}
      {wasOffline && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-xl bg-emerald-500/90 text-white text-xs font-medium shadow-lg backdrop-blur-sm animate-in fade-in slide-in-from-bottom-2">
          网络已恢复
        </div>
      )}
      {showOffline && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-xl bg-red-500/90 text-white text-xs font-medium shadow-lg backdrop-blur-sm">
          网络已断开，请检查连接
        </div>
      )}
      {showDegraded && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[100] px-4 py-2 rounded-xl bg-amber-500/90 text-white text-xs font-medium shadow-lg backdrop-blur-sm">
          {serviceStatus === "degraded" ? "服务暂时不可用，请稍后重试" : "服务配置异常，请检查 API 路由"}
        </div>
      )}
    </NetworkContext.Provider>
  );
}
