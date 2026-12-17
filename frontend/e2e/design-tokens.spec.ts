import { expect, test } from "@playwright/test";

// Same trick as playwright.config.ts: Node globals without @types/node.
declare const process: { getBuiltinModule(id: string): unknown };

interface Fs {
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: "utf8"): string;
}
const fs = process.getBuiltinModule("node:fs") as Fs;

// Built from this file, not from the working directory: the test must scan the same tree from anywhere.
const SRC = decodeURIComponent(new URL("../src", import.meta.url).pathname);
const TOKENS_FILE = `${SRC}/styles.css`;
// Whole files allowed to hold raw colours. Empty on purpose: add a path here only with a reason.
// Not scanned at all (outside src): index.html (<meta name="theme-color">) and public/favicon.svg.
const ALLOWED_FILES: string[] = [];

const NAMED = "white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver|navy|teal|lime|aqua|maroon|olive|fuchsia|brown|gold";
// A hex colour is not an id selector (`#add-form`) and not a fragment link.
const HEX = /#[0-9a-fA-F]{3,8}(?![\w-])/g;
const COLOUR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/g;
// CSS only: a colour keyword in a declaration value (`white-space: pre` is the property, not a value).
const NAMED_IN_VALUE = new RegExp(`:[^;{}]*?(?<![-\\w])(?:${NAMED})(?![-\\w])`, "g");
// Where a `#...` is a reference, not a colour: href="#add", url(#grad), id="#x", querySelector("#add").
const REFERENCE = /(?:\b(?:href|id|for|htmlFor|to|aria-[a-z]+)=["'{`]*|url\(\s*["']?|\b(?:querySelector(?:All)?|getElementById|closest|matches)\(\s*["'`])$/;

/** Comments and strings keep their newlines, so line numbers stay right. */
const blank = (text: string): string => text.replace(/[^\n]/g, " ");

function stripComments(text: string, isCss: boolean): string {
  let out = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  if (!isCss) out = out.replace(/(^|\s)\/\/.*$/gm, (match) => blank(match));
  return out;
}

/** The :root block of the tokens file is the one place where colours are written. */
function withoutRoot(text: string): string {
  const start = text.indexOf(":root {");
  const end = text.indexOf("\n}", start);
  expect(start, ":root block not found").toBeGreaterThanOrEqual(0);
  return text.slice(0, start) + blank(text.slice(start, end + 2)) + text.slice(end + 2);
}

/** `label:line match` for every raw colour in one file's text. */
function findColours(label: string, source: string, isCss: boolean): string[] {
  const found: string[] = [];
  stripComments(source, isCss)
    .split("\n")
    .forEach((line, index) => {
      const at = (match: string) => found.push(`${label}:${index + 1} ${match.trim()}`);
      for (const match of line.matchAll(HEX)) {
        const before = line.slice(0, match.index);
        if (REFERENCE.test(before)) continue;
        // CSS: a hex at the start of a line or after a comma-list is a selector.
        if (isCss && (/^\s*$/.test(before) || /[,{}]\s*$/.test(before))) continue;
        at(match[0]);
      }
      for (const match of line.matchAll(COLOUR_FN)) at(match[0]);
      if (isCss) for (const match of line.matchAll(NAMED_IN_VALUE)) at(match[0]);
    });
  return found;
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
  });
}

test("colours are written only in the :root block of styles.css", () => {
  const files = sources(SRC);
  expect(files, "the scan found no sources").toContain(TOKENS_FILE);
  expect(files.length, "the scan found too few sources").toBeGreaterThan(10);
  const found: string[] = [];
  for (const path of files) {
    if (ALLOWED_FILES.includes(path)) continue;
    let text = fs.readFileSync(path, "utf8");
    if (path === TOKENS_FILE) text = withoutRoot(stripComments(text, true));
    found.push(...findColours(path.slice(SRC.length - 3), text, path.endsWith(".css")));
  }
  expect(found, "raw colours outside :root: add a variable to :root in styles.css").toEqual([]);
});

test("the colour scan reports the right line and skips references and comments", () => {
  const css = ":root {\n  --a: #123456;\n}\n/* #abcdef */\n.x {\n  color: #abc;\n  white-space: pre;\n  border: 1px solid white;\n  background: var(--black);\n}\n#add-form { margin: 0; }\n";
  expect(findColours("f.css", withoutRoot(css), true)).toEqual(["f.css:6 #abc", "f.css:8 : 1px solid white"]);
  const tsx = [
    '<a href="#add">x</a>',
    "<use href={`#add`} />",
    'const fill = "url(#abc)";',
    "// #fff in a comment",
    'const c = { background: "#b4541a" };',
    'const d = "hsl(1 2% 3%)";',
  ].join("\n");
  expect(findColours("f.tsx", tsx, false)).toEqual(["f.tsx:5 #b4541a", "f.tsx:6 hsl("]);
});
