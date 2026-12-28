import { defineConfig } from "blume";
import { filesystem, githubReleases } from "blume/sources";

// The renderer of preview images takes its WebAssembly build when it hears that there are no native addons.
if (process.versions.bless) Object.assign(process.versions, { webcontainer: "bless" });

export default defineConfig({
  title: "BLADE",
  description: "A small runtime for Durable Objects, written in Blood.",
  logo: "/logo.svg",
  deployment: { site: "https://ryuzcorp.com", base: "/blade" },
  github: { owner: "ryuzcorp", repo: "blade", dir: "website" },
  content: {
    sources: [filesystem({ root: "docs" }), githubReleases({ prefix: "changelog", owner: "ryuzcorp", repo: "blade", prereleases: true })],
  },
  navigation: {
    repo: "https://github.com/ryuzcorp/blade",
    actions: [
      { href: "https://ryuzcorp.com/bless", label: "Bless" },
      { href: "https://ryuzcorp.com", label: "Ryuz Corp" },
    ],
    sidebar: [
      { label: "Start", icon: "rocket", items: ["/", "/quickstart", "/compatibility"] },
      { label: "Use", icon: "terminal", items: ["/cli", "/configuration", "/packages", "/workflows", "/tail-workers", "/workers-ai", "/fleet"] },
      { label: "Inside", icon: "cpu", items: ["/how-it-works", "/performance", "/architecture"] },
      { label: "Project", icon: "file-text", items: ["/contributing", "/changelog"] },
    ],
  },
  seo: { robots: true, sitemap: true },
  theme: { accent: { light: "#c8102e", dark: "#ff5a6a" }, radius: "md" },
});
