// Corpus equality gate for src/lib/cn-merge.ts (ADR-0027 revisit):
// the mini-merger must produce BYTE-IDENTICAL output to tailwind-merge
// on every class string and every realistic (cn-base, className-
// override) pair extracted from src/ at runtime. Adding a utility
// family the classifier does not model fails here loudly. tailwind-
// merge stays as the test oracle (devDependency); src/ no longer
// imports it, so it leaves the client bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { twMerge } from "tailwind-merge";
import { cnMerge, cnClassifies } from "../src/lib/cn-merge.ts";

const SRC = new URL("../src/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function walk(dir, out = []) {
  // .tsx only: every cn() call site and className lives there today
  // (src/lib/utils.ts is the cn definition itself). Scanning .ts lib
  // files pulls prose/data strings into the corpus as false positives.
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(e)) out.push(p);
  }
  return out;
}

function stringsIn(text) {
  const out = [];
  const re = /"([^"\n]{1,400})"|'([^'\n]{1,400})'|`([^`$]{1,400})`/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const CLASSY =
  /(^|\s)(bg-|text-|font-|px-|py-|pt-|pb-|pl-|pr-|p-|m[xylrbtse]?-|w-|h-|min-w-|min-h-|max-w-|max-h-|flex|grid|block|hidden|rounded|border|ring|shadow|gap-|space-|size-|items-|justify-|content-|self-|col-|row-|order-|absolute|relative|fixed|sticky|static|inset-|top-|bottom-|left-|right-|z-|opacity-|overflow|truncate|whitespace|leading-|tracking-|underline|italic|uppercase|lowercase|capitalize|line-clamp|aspect-|object-|pointer-events|select-|cursor-|transition|duration-|ease-|delay-|animate-|transform|scale-|rotate-|translate-|origin-|stroke-|fill-|divide-|outline|indent-|align-|break-|list-|sr-only|container|group|shrink|grow|basis-|visible|invisible|collapse)/;
function classy(s) {
  if (!CLASSY.test(s)) return false;
  const stripped = s.replace(/\[[^\]]*\]/g, "");
  if (/https?:|@\//.test(stripped)) return false;
  if (stripped.includes("${")) return false;
  // Every whitespace token must look like a utility token: starts with a
  // lowercase letter (or - / [ / !), and contains no sentence/code
  // punctuation outside brackets. Keeps prose and code fragments out.
  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  // Hyphen-less tokens are only plausible as utilities when they are
  // known single-word utilities or carry a modifier/arbitrary part;
  // this keeps lowercase prose words out of the corpus.
  const SINGLE_WORD = new Set([
    "flex",
    "grid",
    "hidden",
    "block",
    "inline",
    "container",
    "truncate",
    "underline",
    "italic",
    "uppercase",
    "lowercase",
    "capitalize",
    "absolute",
    "relative",
    "fixed",
    "sticky",
    "static",
    "visible",
    "invisible",
    "collapse",
    "group",
    "outline",
    "shadow",
    "ring",
    "border",
    "blur",
    "invert",
    "sepia",
    "grayscale",
    "transition",
    "antialiased",
    "isolate",
    "transform",
    "grow",
    "shrink",
  ]);
  return tokens.every(
    (t) =>
      /^-?!?\[?[a-z][\w:\[\].#%/-]*$/.test(t) &&
      !t.endsWith(".") &&
      (t.includes("-") || t.includes(":") || t.includes("[") || SINGLE_WORD.has(t)),
  );
}

const files = walk(SRC);
const stringsByFile = new Map();
const allStrings = new Set();
for (const f of files) {
  const rel = relative(SRC, f).split("\\").join("/");
  // Strings containing a trailing-dash token are template fragments
  // (`text-${size}` prefixes), never standalone classes at runtime;
  // twMerge's own fragment handling is inconsistent per family
  // ("size-" kept, "text-" removed), so they are out of corpus scope.
  const found = new Set(
    stringsIn(readFileSync(f, "utf8")).filter(
      (s) => classy(s) && !s.split(/\s+/).some((t) => t.endsWith("-")),
    ),
  );
  stringsByFile.set(rel, [...found]);
  for (const s of found) allStrings.add(s);
}

// Component -> ui file whose cn()/cva strings form its bases.
const COMPONENT_FILE = {
  Button: "components/ui/button.tsx",
  Badge: "components/ui/badge.tsx",
  Input: "components/ui/input.tsx",
  Textarea: "components/ui/textarea.tsx",
  Alert: "components/ui/alert.tsx",
  AlertTitle: "components/ui/alert.tsx",
  AlertDescription: "components/ui/alert.tsx",
  Card: "components/ui/card.tsx",
  CardHeader: "components/ui/card.tsx",
  CardTitle: "components/ui/card.tsx",
  CardDescription: "components/ui/card.tsx",
  CardContent: "components/ui/card.tsx",
  CardFooter: "components/ui/card.tsx",
  Skeleton: "components/ui/skeleton.tsx",
  Progress: "components/ui/progress.tsx",
  ScrollArea: "components/ui/scroll-area.tsx",
  Tabs: "components/ui/tabs.tsx",
  TabsList: "components/ui/tabs.tsx",
  TabsTrigger: "components/ui/tabs.tsx",
  TabsContent: "components/ui/tabs.tsx",
  DialogContent: "components/ui/dialog.tsx",
  DialogTitle: "components/ui/dialog.tsx",
  DialogDescription: "components/ui/dialog.tsx",
  DialogHeader: "components/ui/dialog.tsx",
  DialogFooter: "components/ui/dialog.tsx",
  AlertDialogContent: "components/ui/alert-dialog.tsx",
  AlertDialogTitle: "components/ui/alert-dialog.tsx",
  AlertDialogDescription: "components/ui/alert-dialog.tsx",
  AlertDialogHeader: "components/ui/alert-dialog.tsx",
  AlertDialogFooter: "components/ui/alert-dialog.tsx",
  SelectTrigger: "components/ui/select.tsx",
  SelectContent: "components/ui/select.tsx",
  SelectItem: "components/ui/select.tsx",
  SelectLabel: "components/ui/select.tsx",
  SelectSeparator: "components/ui/select.tsx",
  SelectScrollUpButton: "components/ui/select.tsx",
  SelectScrollDownButton: "components/ui/select.tsx",
};

function overridesFor(component) {
  const out = new Set();
  const re = new RegExp(
    "<" + component + '\\b[\\s\\S]*?className=(?:"([^"]+)"|\\{`([^`$]{1,400})`\\})',
    "g",
  );
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    let m;
    while ((m = re.exec(text))) {
      const s = m[1] ?? m[2];
      if (s && classy(s)) out.add(s);
    }
  }
  return [...out];
}

test("cnMerge matches twMerge on every corpus string alone", () => {
  const failures = [];
  for (const s of allStrings) {
    const mine = cnMerge(s);
    const oracle = twMerge(s);
    if (mine !== oracle) failures.push({ s, mine, oracle });
  }
  assert.deepEqual(failures.slice(0, 10), [], `${failures.length} single-string mismatches`);
});

test("cnMerge matches twMerge on every (ui base, className override) pair", () => {
  const failures = [];
  let pairs = 0;
  for (const [component, file] of Object.entries(COMPONENT_FILE)) {
    const bases = stringsByFile.get(file) ?? [];
    const overrides = overridesFor(component);
    for (const base of bases) {
      for (const override of overrides) {
        pairs += 1;
        const input = `${base} ${override}`;
        const mine = cnMerge(input);
        const oracle = twMerge(input);
        if (mine !== oracle && failures.length < 10) {
          failures.push({ component, base, override, mine, oracle });
        }
      }
    }
  }
  assert.ok(pairs > 200, `corpus too small to mean anything: ${pairs} pairs`);
  assert.deepEqual(failures, [], `pair mismatches (showing first ${failures.length})`);
});

// Tokens the classifier intentionally treats as singletons (never
// conflict). Everything else in the corpus must classify; adding a
// new utility family without modelling it fails here.
const SINGLETONS = new Set(["group", "wash-field"]); // wash-field: custom CSS class in globals.css, not a Tailwind utility

test("every corpus token is classified or allowlisted", () => {
  const unclassified = new Set();
  for (const s of allStrings) {
    for (const token of s.split(/\s+/).filter(Boolean)) {
      if (token.endsWith("-")) continue; // template fragment, not a utility
      if (!cnClassifies(token) && !SINGLETONS.has(token)) unclassified.add(token);
    }
  }
  assert.deepEqual([...unclassified].sort(), []);
});

test("cnMerge basics: order, dedupe, modifiers, negatives", () => {
  assert.equal(cnMerge("p-2 p-4"), "p-4");
  assert.equal(cnMerge("p-4 px-2"), "p-4 px-2");
  assert.equal(cnMerge("px-2 p-4"), "p-4");
  assert.equal(cnMerge("hover:bg-red-500 bg-blue-500"), "hover:bg-red-500 bg-blue-500");
  assert.equal(cnMerge("bg-red-500 hover:bg-blue-500"), "bg-red-500 hover:bg-blue-500");
  assert.equal(cnMerge("mt-2 -mt-4"), "-mt-4");
  assert.equal(cnMerge("unknown-a unknown-b unknown-a"), "unknown-b unknown-a");
});
