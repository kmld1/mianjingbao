import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router-dom";
import { I18nProvider } from "@/i18n";
import { ThemeProvider } from "@/theme/theme-context";
import { ToastProvider } from "@/components/ui/toast";
import { router } from "@/app/router";
import "@/styles/tokens.css";
import "@/styles/base.css";
import "@/styles/components.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 本地桌面应用：失败不自动重试，避免对本地服务造成重复压力。
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

const root = document.getElementById("root");
if (!root) throw new Error("root element missing");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <I18nProvider>
          <ToastProvider>
            <RouterProvider router={router} useTransitions={false} />
          </ToastProvider>
        </I18nProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);