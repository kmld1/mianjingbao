import type { Metadata, Viewport } from "next";
import { getLocale } from "next-intl/server";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/theme-provider";
import { THEME_BOOTSTRAP } from "@/components/theme-state";
import "./globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#4f5f8f",
};

export const metadata: Metadata = {
  title: {
    template: "%s | MianJingBao",
    default: "MianJingBao",
  },
  description: "MianJingBao interview review and mock interview training system.",
  keywords: ["MianJingBao", "interview review", "mock interview", "interview training"],
  openGraph: {
    title: "MianJingBao",
    description: "Interview review and mock interview training system.",
    type: "website",
    siteName: "MianJingBao",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  return (
    <html
      lang={locale}
      className="h-full antialiased"
      data-desktop={process.env.MIANJINGBAO_DESKTOP_MODE === "1" ? "true" : undefined}
      data-platform={process.platform}
      suppressHydrationWarning
    >
      <head>
        <meta name="application-name" content="MianJingBao" />
        <link rel="icon" type="image/svg+xml" href="/icon.svg" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="min-h-full flex flex-col font-sans">
        <ThemeProvider>
          {children}
          <Toaster position="top-center" richColors />
        </ThemeProvider>
      </body>
    </html>
  );
}
