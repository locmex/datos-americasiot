import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Las fuentes se sirven desde nuestro dominio (public/fonts). Si dependen de
// fonts.googleapis.com, una red que bloquea Google (antivirus, firewall o proxy
// del cliente) deja los iconos como texto: "search", "check_box_outline_blank"...
const root = resolve(__dirname, "../..");
const css = readFileSync(resolve(__dirname, "fonts.css"), "utf8");
const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]);

describe("fonts.css", () => {
  it("does not load anything from an external host", () => {
    expect(css).not.toMatch(/@import/);
    expect(urls.filter((u) => /^(https?:)?\/\//.test(u))).toEqual([]);
  });

  it("points every font url at a file in public/", () => {
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      expect(existsSync(resolve(root, "public", u.replace(/^\//, ""))), u).toBe(true);
    }
  });

  it("declares the icon and monospace families the app uses", () => {
    expect(css).toMatch(/font-family:\s*["']Material Symbols Outlined["']/);
    expect(css).toMatch(/font-family:\s*["']IBM Plex Mono["']/);
  });
});
