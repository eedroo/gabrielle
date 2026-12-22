import type { MetadataRoute } from "next";
import { site } from "@/content/site";

export default function robots(): MetadataRoute.Robots {
  // Before launch (no official domain configured) nothing is indexed.
  if (!site.indexable) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/whatsapp", "/api"] },
    sitemap: new URL("/sitemap.xml", site.url).toString(),
  };
}
