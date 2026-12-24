import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Wyvern Money",
    short_name: "Wyvern Money",
    description: "Self-hosted personal & family finance.",
    start_url: "/overview",
    scope: "/",
    display: "standalone",
    background_color: "#0f0f14",
    theme_color: "#0f0f14",
    categories: ["finance", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Transactions", url: "/transactions", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Accounts", url: "/accounts", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
