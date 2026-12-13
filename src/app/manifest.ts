import type { MetadataRoute } from "next";

// PWA manifest (Goal 6/7): installable shell metadata. PHI responses are
// deliberately NOT cached by the service worker (see public/sw.js and
// ADR-0024) — offline support covers the app shell and this fallback.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MediClarity",
    short_name: "MediClarity",
    description:
      "Turn lab PDFs and photos into structured, source-linked results you can understand, compare, and share.",
    start_url: "/",
    display: "standalone",
    background_color: "#fdfbf7",
    theme_color: "#0f766e",
    icons: [{ src: "/favicon.ico", sizes: "any", type: "image/x-icon" }],
  };
}
