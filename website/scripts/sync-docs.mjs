// @decision DEC-WEBSITE-SLICE4-002
// Title: Build-time doc copy over content-collection symlink
// Status: accepted
// Rationale: Option 2 from the design spec -- explicit copy at prebuild.
// Source files (docs/*.md) are read-only; writes only to website/src/content/docs/

import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const websiteRoot = join(__dirname, "..");
const monorepoRoot = join(websiteRoot, "..");
const srcDocs = join(monorepoRoot, "docs");
const destDocs = join(websiteRoot, "src", "content", "docs");

mkdirSync(destDocs, { recursive: true });

const DOCS_MAP = [
  { src: "USING_YAKCC.md",     dest: "using-yakcc.md" },
  { src: "ARCHITECTURE.md",    dest: "architecture.md" },
  { src: "ATOMS.md",           dest: "atoms.md" },
  { src: "GRAPH.md",           dest: "graph.md" },
  { src: "LEAVES.md",          dest: "leaves.md" },
  { src: "INTEGRATION.md",     dest: "integration.md" },
  { src: "INTERFACES.md",      dest: "interfaces.md" },
  { src: "ROADMAP.md",         dest: "roadmap.md" },
  { src: "TROUBLESHOOTING.md", dest: "troubleshooting.md" },
];

// Relative links between docs: a link to a synced doc becomes its site route; any other
// relative link (a doc that is not synced, a file in the repository) goes to GitHub.
const GITHUB_DOCS = "https://github.com/cneckar/yakcc/blob/main/docs/";
const ROUTES = new Map(DOCS_MAP.map(({ src, dest }) => [src, "/docs/" + dest.replace(/\.md$/, "") + "/"]));
function rewriteLinks(markdown) {
  return markdown.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^(https?:|mailto:|#|\/)/.test(target)) return whole;
    const [path, fragment] = target.split("#");
    const suffix = fragment !== undefined ? "#" + fragment : "";
    const route = ROUTES.get(path);
    if (route !== undefined) return "](" + route + suffix + ")";
    return "](" + new URL(path, GITHUB_DOCS).href + suffix + ")";
  });
}

let allPresent = true;
for (const { src, dest } of DOCS_MAP) {
  const srcPath = join(srcDocs, src);
  const destPath = join(destDocs, dest);
  if (!existsSync(srcPath)) {
    console.error("[sync-docs] ERROR: source not found: " + srcPath);
    allPresent = false;
    continue;
  }
  writeFileSync(destPath, rewriteLinks(readFileSync(srcPath, "utf8")));
  console.log("[sync-docs] copied " + src + " -> " + dest);
}

if (!allPresent) { process.exit(1); }
console.log("[sync-docs] done -- " + DOCS_MAP.length + " docs synced");
