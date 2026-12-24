import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { Providers } from "@/components/providers";
import { NONCE_HEADER } from "@/lib/http/csp";
import { cn } from "@/lib/utils";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Wyvern Money", template: "%s · Wyvern Money" },
  description: "Self-hosted personal & family finance.",
  applicationName: "Wyvern Money",
  appleWebApp: { capable: true, title: "Wyvern Money", statusBarStyle: "black-translucent" },
  formatDetection: { telephone: false, email: false, address: false },
  // Browser tab: favicon.ico (16/32/48, file convention) plus a 64px PNG for high-density screens.
  icons: { icon: [{ url: "/icons/favicon-64.png", sizes: "64x64", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0f0f14" },
    { media: "(prefers-color-scheme: light)", color: "#fafafc" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The page's own scripts run only with this request's nonce (`proxy.ts`); reading it also keeps every page, "not found"
  // included, from being built in advance without one.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning className={cn(GeistSans.variable, GeistMono.variable)}>
      <body className="min-h-dvh bg-background font-sans text-foreground antialiased">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
