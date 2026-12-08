import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Toaster } from "sonner";
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, directionOf, resolveLocale } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/provider";

// Self-hosted (SIL Open Font License) so builds and page loads never depend on reaching Google Fonts.
const geistSans = localFont({
  src: "./fonts/Geist-Variable.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
  display: "swap",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"),
  title: { default: "LaylaFlow - AI Workflow Automation", template: "%s | LaylaFlow" },
  description: "Build workflows visually, add AI agents, and keep a person in the loop for anything that matters. Free to start.",
  keywords: ["LaylaFlow", "workflow automation", "AI", "no-code", "integrations", "RAG"],
  authors: [{ name: "LaylaFlow" }],
  icons: { icon: "/brand/laylaflow-mark.svg", shortcut: "/brand/laylaflow-mark.svg" },
  openGraph: {
    title: "LaylaFlow - AI Workflow Automation",
    description: "Build workflows visually, add AI agents, and approve what matters before it runs.",
    siteName: "LaylaFlow",
    type: "website",
  },
};

// AUDIT fix (M-2): the CSP in proxy.ts is nonce-based, and nonce-based CSP
// requires every page to be dynamically rendered — static HTML is generated
// at build time and cannot carry a per-request nonce (Next.js CSP guide).
// This is an authenticated application whose API responses are already
// no-store, so per-request rendering is the correct default here.
export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // A saved language choice wins, then the browser's language, then English.
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const locale = resolveLocale({ cookie: cookieStore.get(LOCALE_COOKIE)?.value, acceptLanguage: headerStore.get("accept-language") });
  return (
    <html lang={locale} dir={directionOf(locale)} suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        <I18nProvider locale={locale}>{children}</I18nProvider>
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
