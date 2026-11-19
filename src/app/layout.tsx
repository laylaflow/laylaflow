import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "sonner";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"),
  title: { default: "FlowPilot - AI Workflow Automation", template: "%s | FlowPilot" },
  description: "Build workflows visually, add AI agents, and keep a person in the loop for anything that matters. Free to start.",
  keywords: ["FlowPilot", "workflow automation", "AI", "no-code", "integrations", "RAG"],
  authors: [{ name: "FlowPilot" }],
  openGraph: {
    title: "FlowPilot - AI Workflow Automation",
    description: "Build workflows visually, add AI agents, and approve what matters before it runs.",
    siteName: "FlowPilot",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
