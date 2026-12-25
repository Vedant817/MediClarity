import type React from "react";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Script from "next/script";
import { ThemeProvider } from "@/components/theme-provider";
import { serverEnv } from "@/lib/env";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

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
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased font-sans`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          enableSystem={false}
          disableTransitionOnChange
        >
          {serverEnv.NODE_ENV === "production" ? (
            <Script id="sw-register" strategy="afterInteractive">
              {`if("serviceWorker" in navigator){window.addEventListener("load",function(){navigator.serviceWorker.register("/sw.js").catch(function(){})})}`}
            </Script>
          ) : null}
          <Script id="text-size-init" strategy="beforeInteractive">
            {`try{var v=localStorage.getItem("mediclarity-text-size");if(v==="large"){document.documentElement.dataset.textSize="large"}}catch(e){}`}
          </Script>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
