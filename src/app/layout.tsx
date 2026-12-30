import type React from "react";
import { preload } from "react-dom";
import type { Metadata } from "next";
import { Geist_Mono } from "next/font/google";
import "./globals.css";
import Script from "next/script";
import { ThemeProvider } from "@/components/theme-provider";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { serverEnv } from "@/lib/env";

// Geist Sans is self-hosted (public/fonts/, @font-face in globals.css)
// so the LCP text font can be preloaded from <head> at a stable URL —
// next/font emitted no preload links for it (measured 2026-12-25:
// LCP font discovered only after the render-blocking stylesheet).
// Geist Mono stays on next/font below.

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  // Mono only styles small labels; preloading it competes with the LCP
  // text font on throttled connections (frontend audit item 5).
  preload: false,
});

export const metadata: Metadata = {
  title: "MediClarity - Lab PDFs to Comparable Health Data",
  description:
    "Turn lab PDFs and photos into structured, source-linked results you can understand, compare, and share.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  preload("/fonts/geist-sans-latin.woff2", {
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
  });
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${geistMono.variable} antialiased font-sans`}>
        <ThemeProvider>
          {serverEnv.NODE_ENV === "production" ? <ServiceWorkerRegister /> : null}
          <Script id="theme-init" strategy="beforeInteractive">
            {`try{var t=localStorage.getItem("mediclarity-theme");var d=t==="dark"||((t==="system"||!t)&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d){document.documentElement.classList.add("dark")}}catch(e){}`}
          </Script>
          <Script id="text-size-init" strategy="beforeInteractive">
            {`try{var v=localStorage.getItem("mediclarity-text-size");if(v==="large"){document.documentElement.dataset.textSize="large"}}catch(e){}`}
          </Script>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
