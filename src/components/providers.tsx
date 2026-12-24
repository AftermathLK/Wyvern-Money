"use client";

import { ThemeProvider } from "next-themes";
import { useEffect } from "react";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

function ServiceWorkerRegistration() {
  useEffect(() => {
    // Service workers need a secure context (HTTPS or localhost) and are skipped in dev.
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* non-fatal: the app works without offline support */
    });
  }, []);
  return null;
}

export function Providers({ nonce, children }: { nonce?: string; children: React.ReactNode }) {
  return (
    <ThemeProvider nonce={nonce} attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={250}>
        {children}
        {/* Below the 56px top bar so toasts never cover the bell / theme / user controls. */}
        <Toaster position="top-right" offset={{ top: 68 }} mobileOffset={{ top: 64 }} duration={6000} closeButton />
      </TooltipProvider>
      <ServiceWorkerRegistration />
    </ThemeProvider>
  );
}
