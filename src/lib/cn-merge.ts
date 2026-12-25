// Corpus-tested tailwind-merge replacement (ADR-0027 revisit trigger met
// by measurement): same conflict semantics as twMerge for the class
// families this codebase actually uses, verified pair-by-pair against
// twMerge itself in tests/cn-merge-corpus.test.mjs. The test extracts
// every cn() base string and ui-component className override from src/
// at runtime, so a future utility outside the classifier fails the
// suite loudly instead of silently mis-merging. Unknown tokens never
// conflict (kept), matching twMerge's treatment of non-utilities.

const DISPLAY = new Set([
  "block",
  "inline-block",
  "inline",
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "hidden",
  "contents",
  "flow-root",
  "list-item",
  "table",
  "inline-table",
  "table-caption",
  "table-cell",
  "table-column",
  "table-column-group",
  "table-footer-group",
  "table-header-group",
  "table-row-group",
  "table-row",
]);
const POSITION = new Set(["static", "fixed", "absolute", "relative", "sticky"]);
const VISIBILITY = new Set(["visible", "invisible", "collapse"]);
const TEXT_ALIGN = new Set(["left", "center", "right", "justify", "start", "end"]);
const FONT_SIZE = new Set([
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
  "8xl",
  "9xl",
]);
const FONT_WEIGHT = new Set([
  "thin",
  "extralight",
  "light",
  "normal",
  "medium",
  "semibold",
  "bold",
  "extrabold",
  "black",
]);
const BORDER_STYLE = new Set(["solid", "dashed", "dotted", "double", "hidden", "none"]);
const OUTLINE_STYLE = new Set(["solid", "dashed", "dotted", "double", "hidden", "none"]);
const SHADOW_SIZE = new Set(["shadow", "sm", "md", "lg", "xl", "2xl", "inner", "none"]);
const DECORATION_STYLE = new Set(["solid", "double", "dotted", "dashed", "wavy"]);
const OBJECT_FIT = new Set(["contain", "cover", "fill", "none", "scale-down"]);

function isArbitrary(s: string): boolean {
  return s.startsWith("[");
}
function arbitraryIsColor(s: string): boolean {
  const inner = s.slice(1);
  return (
    inner.startsWith("#") || /^(rgb|hsl|oklch|oklab|lab|lch|color|color-mix|var\()/i.test(inner)
  );
}
function isLengthArbitrary(s: string): boolean {
  return isArbitrary(s) && !arbitraryIsColor(s);
}
function isNumberish(s: string): boolean {
  return /^[\d./]+$/.test(s) || isLengthArbitrary(s);
}

function borderGroup(base: string): string {
  const rest = base.slice("border".length); // "", "-2", "-x-4", "-brand-teal"
  if (rest === "") return "border-w";
  const body = rest.slice(1);
  if (isNumberish(body)) return "border-w";
  const side = body.match(/^([xytrbl])(?:-(.*))?$/)?.[1];
  if (side) {
    const after = body.slice(side.length + 1);
    if (after === "" || isNumberish(after)) return `border-w-${side}`;
    return `border-color-${side}`;
  }
  if (BORDER_STYLE.has(body)) return "border-style";
  return "border-color";
}

function classify(rawBase: string): string | null {
  let base = rawBase;
  if (base.startsWith("!")) base = base.slice(1);
  if (base.endsWith("!")) base = base.slice(0, -1);
  if (base.startsWith("-") && !base.startsWith("-sr-only")) base = base.slice(1);
  // Template fragments ("size-" from `size-${n}`) are not utilities;
  // twMerge leaves them untouched, and so do we.
  if (base.endsWith("-")) return null;

  if (DISPLAY.has(base)) return "display";
  if (POSITION.has(base)) return "position";
  if (VISIBILITY.has(base)) return "visibility";
  if (base === "sr-only" || base === "not-sr-only") return "sr";
  if (base === "container") return "container";
  if (base === "truncate") return "truncate";
  if (base === "italic" || base === "not-italic") return "font-style";
  if (["uppercase", "lowercase", "capitalize", "normal-case"].includes(base)) {
    return "text-transform";
  }
  if (["underline", "overline", "line-through", "no-underline"].includes(base)) {
    return "decoration-line";
  }
  if (base === "text-ellipsis" || base === "text-clip") return "text-overflow";
  if (["text-wrap", "text-nowrap", "text-balance", "text-pretty"].includes(base)) {
    return "text-wrap";
  }
  if (base === "antialiased" || base === "subpixel-antialiased") return "font-smoothing";
  if (base === "isolate" || base === "isolation-auto") return "isolation";
  if (base === "outline") return "outline-w";
  if (base === "outline-none" || base.startsWith("outline-")) {
    const rest = base.slice("outline-".length);
    if (OUTLINE_STYLE.has(rest)) return "outline-style";
    if (isLengthArbitrary(rest)) return "outline-w";
    if (isArbitrary(rest)) return "outline-color";
    if (/^\d/.test(rest)) return "outline-w";
    return "outline-color";
  }
  if (base === "ring" || base.startsWith("ring-")) {
    if (base === "ring-inset") return "ring-inset";
    if (base.startsWith("ring-offset-")) {
      const rest = base.slice("ring-offset-".length);
      return isNumberish(rest) ? "ring-offset-w" : "ring-offset-color";
    }
    if (base === "ring") return "ring-w";
    const rest = base.slice("ring-".length);
    return isNumberish(rest) ? "ring-w" : "ring-color";
  }
  if (base === "border" || base.startsWith("border-")) return borderGroup(base);
  if (base.startsWith("divide-")) {
    const rest = base.slice("divide-".length);
    if (rest === "x-reverse") return "divide-x-reverse";
    if (rest === "y-reverse") return "divide-y-reverse";
    const side = rest.match(/^([xy])(?:-(.*))?$/)?.[1];
    if (side) return `divide-w-${side}`;
    if (BORDER_STYLE.has(rest)) return "divide-style";
    return "divide-color";
  }
  if (base === "rounded" || base.startsWith("rounded-")) {
    const rest = base.slice("rounded".length).replace(/^-/, "");
    const corner = rest.match(/^(tl|tr|br|bl)(?:-|$)/)?.[1];
    if (corner) return `rounded-${corner}`;
    const side = rest.match(/^([trbl])(?:-|$)/)?.[1];
    if (side) return `rounded-${side}`;
    return "rounded";
  }
  if (base.startsWith("underline-offset-")) return "underline-offset";
  if (base.startsWith("decoration-")) {
    const rest = base.slice("decoration-".length);
    if (DECORATION_STYLE.has(rest)) return "decoration-style";
    return isNumberish(rest) ? "decoration-thickness" : "decoration-color";
  }
  const spacing = base.match(/^([mp][xytrblse]?)-/);
  if (spacing) return spacing[1];
  if (base.startsWith("gap-x-")) return "gap-x";
  if (base.startsWith("gap-y-")) return "gap-y";
  if (base.startsWith("gap-")) return "gap";
  if (base.startsWith("space-x-reverse")) return "space-x-reverse";
  if (base.startsWith("space-y-reverse")) return "space-y-reverse";
  if (base.startsWith("space-x-")) return "space-x";
  if (base.startsWith("space-y-")) return "space-y";
  if (base.startsWith("inset-x-")) return "inset-x";
  if (base.startsWith("inset-y-")) return "inset-y";
  if (base.startsWith("inset-")) return "inset";
  if (base.startsWith("top-")) return "top";
  if (base.startsWith("right-")) return "right";
  if (base.startsWith("bottom-")) return "bottom";
  if (base.startsWith("left-")) return "left";
  if (base.startsWith("min-w-")) return "min-w";
  if (base.startsWith("max-w-")) return "max-w";
  if (base.startsWith("min-h-")) return "min-h";
  if (base.startsWith("max-h-")) return "max-h";
  if (base.startsWith("size-")) return "size";
  if (base.startsWith("w-")) return "w";
  if (base.startsWith("h-")) return "h";
  if (
    base === "flex-row" ||
    base === "flex-row-reverse" ||
    base === "flex-col" ||
    base === "flex-col-reverse"
  ) {
    return "flex-dir";
  }
  if (base === "flex-wrap" || base === "flex-wrap-reverse" || base === "flex-nowrap") {
    return "flex-wrap";
  }
  if (base === "flex-grow" || base.startsWith("flex-grow-")) return "flex-grow-legacy";
  if (base === "flex-shrink" || base.startsWith("flex-shrink-")) return "flex-shrink-legacy";
  if (base.startsWith("shrink")) return "shrink";
  if (base.startsWith("grow")) return "grow";
  if (base.startsWith("basis-")) return "flex-basis";
  if (/^flex-(\d|auto|initial|none|\[)/.test(base)) return "flex-value";
  if (base.startsWith("grid-cols-")) return "grid-cols";
  if (base.startsWith("grid-rows-")) return "grid-rows";
  if (base.startsWith("grid-flow-")) return "grid-flow";
  if (base.startsWith("col-span-")) return "col-span";
  if (base.startsWith("col-start-")) return "col-start";
  if (base.startsWith("col-end-")) return "col-end";
  if (base.startsWith("row-span-")) return "row-span";
  if (base.startsWith("row-start-")) return "row-start";
  if (base.startsWith("row-end-")) return "row-end";
  if (base.startsWith("text-")) {
    const rest = base.slice("text-".length);
    if (TEXT_ALIGN.has(rest)) return "text-align";
    if (FONT_SIZE.has(rest)) return "font-size";
    if (isArbitrary(rest)) return arbitraryIsColor(rest) ? "text-color" : "font-size";
    return "text-color";
  }
  if (base.startsWith("font-")) {
    const rest = base.slice("font-".length);
    if (FONT_WEIGHT.has(rest) || isArbitrary(rest)) return "font-weight";
    return "font-family";
  }
  if (base.startsWith("bg-")) {
    const rest = base.slice("bg-".length);
    if (
      rest === "none" ||
      rest.startsWith("gradient-to-") ||
      rest.startsWith("linear-to-") ||
      rest.startsWith("radial-") ||
      rest.startsWith("conic-") ||
      rest.startsWith("[url(")
    ) {
      return "bg-image";
    }
    if (["fixed", "local", "scroll"].includes(rest)) return "bg-attachment";
    if (["auto", "cover", "contain"].includes(rest)) return "bg-size";
    if (rest.startsWith("repeat") || rest === "no-repeat") return "bg-repeat";
    return "bg-color";
  }
  if (base.startsWith("from-")) return "gradient-from";
  if (base.startsWith("via-")) return "gradient-via";
  if (base.startsWith("to-")) return "gradient-to";
  if (base.startsWith("backdrop-")) return "backdrop-filter";
  if (base.startsWith("leading-")) return "leading";
  if (base.startsWith("tracking-")) return "tracking";
  if (base.startsWith("indent-")) return "indent";
  if (base.startsWith("list-")) return "list";
  if (base.startsWith("z-")) return "z";
  if (base.startsWith("order-")) return "order";
  if (base.startsWith("opacity-")) return "opacity";
  if (base.startsWith("cursor-")) return "cursor";
  if (base.startsWith("touch-")) return "touch";
  if (base.startsWith("select-")) return "select";
  if (base.startsWith("pointer-events-")) return "pointer-events";
  if (base.startsWith("object-")) {
    const rest = base.slice("object-".length);
    return OBJECT_FIT.has(rest) ? "object-fit" : "object-position";
  }
  if (base.startsWith("overflow-x-")) return "overflow-x";
  if (base.startsWith("overflow-y-")) return "overflow-y";
  if (base.startsWith("overflow-")) return "overflow";
  if (base.startsWith("whitespace-")) return "whitespace";
  if (base.startsWith("break-before-")) return "break-before";
  if (base.startsWith("break-after-")) return "break-after";
  if (base.startsWith("break-")) return "break";
  if (base.startsWith("line-clamp-")) return "line-clamp";
  const scroll = base.match(/^scroll-(m|p)([xytrblse])-/);
  if (scroll) return `scroll-${scroll[1]}${scroll[2]}`;
  if (base === "shadow" || base.startsWith("shadow-")) {
    const rest = base === "shadow" ? "" : base.slice("shadow-".length);
    return rest === "" || SHADOW_SIZE.has(rest) || isLengthArbitrary(rest)
      ? "shadow"
      : "shadow-color";
  }
  if (base === "transition" || base.startsWith("transition-")) return "transition";
  if (base.startsWith("duration-")) return "duration";
  if (base.startsWith("ease-")) return "ease";
  if (base.startsWith("delay-")) return "delay";
  if (base.startsWith("animate-")) return "animate";
  if (base.startsWith("justify-items-")) return "justify-items";
  if (base.startsWith("justify-")) return "justify-content";
  if (base.startsWith("items-")) return "align-items";
  if (base.startsWith("content-")) return "align-content";
  if (base.startsWith("self-")) return "align-self";
  if (base.startsWith("place-items-")) return "place-items";
  if (base.startsWith("place-content-")) return "place-content";
  if (base.startsWith("place-self-")) return "place-self";
  if (base.startsWith("fill-")) return "fill";
  if (base.startsWith("stroke-")) return "stroke";
  if (base.startsWith("accent-")) return "accent";
  if (base.startsWith("caret-")) return "caret-color";
  if (base === "blur" || base.startsWith("blur-")) return "blur";
  if (base.startsWith("brightness-")) return "brightness";
  if (base.startsWith("contrast-")) return "contrast";
  if (base.startsWith("grayscale")) return "grayscale";
  if (base.startsWith("invert")) return "invert";
  if (base.startsWith("sepia")) return "sepia";
  if (base.startsWith("saturate-")) return "saturate";
  if (base.startsWith("hue-rotate-")) return "hue-rotate";
  if (base.startsWith("translate-x-")) return "translate-x";
  if (base.startsWith("translate-y-")) return "translate-y";
  if (base.startsWith("translate-")) return "translate";
  if (base.startsWith("scale-x-")) return "scale-x";
  if (base.startsWith("scale-y-")) return "scale-y";
  if (base.startsWith("scale-")) return "scale";
  if (base.startsWith("rotate-x-")) return "rotate-x";
  if (base.startsWith("rotate-y-")) return "rotate-y";
  if (base.startsWith("rotate-")) return "rotate";
  if (base.startsWith("skew-x-")) return "skew-x";
  if (base.startsWith("skew-y-")) return "skew-y";
  if (base.startsWith("origin-")) return "transform-origin";
  if (base.startsWith("aspect-")) return "aspect";
  return null;
}

// Groups removed when a later class of the key group arrives (same
// modifier chain only). Mirrors twMerge's conflictingClassGroups for
// the families above; verified by corpus equality tests.
const CONFLICTS: Record<string, string[]> = {
  p: ["px", "py", "pt", "pr", "pb", "pl", "ps", "pe"],
  px: ["pl", "pr", "ps", "pe"],
  py: ["pt", "pb"],
  m: ["mx", "my", "mt", "mr", "mb", "ml", "ms", "me"],
  mx: ["ml", "mr", "ms", "me"],
  my: ["mt", "mb"],
  gap: ["gap-x", "gap-y"],
  size: ["w", "h"],
  inset: ["inset-x", "inset-y", "top", "right", "bottom", "left"],
  "inset-x": ["left", "right"],
  "inset-y": ["top", "bottom"],
  rounded: [
    "rounded-t",
    "rounded-r",
    "rounded-b",
    "rounded-l",
    "rounded-tl",
    "rounded-tr",
    "rounded-br",
    "rounded-bl",
  ],
  "rounded-t": ["rounded-tl", "rounded-tr"],
  "rounded-r": ["rounded-tr", "rounded-br"],
  "rounded-b": ["rounded-br", "rounded-bl"],
  "rounded-l": ["rounded-tl", "rounded-bl"],
  "border-w": ["border-w-x", "border-w-y", "border-w-t", "border-w-r", "border-w-b", "border-w-l"],
  "border-w-x": ["border-w-l", "border-w-r"],
  "border-w-y": ["border-w-t", "border-w-b"],
  "border-color": [
    "border-color-x",
    "border-color-y",
    "border-color-t",
    "border-color-r",
    "border-color-b",
    "border-color-l",
  ],
  "border-color-x": ["border-color-l", "border-color-r"],
  "border-color-y": ["border-color-t", "border-color-b"],
  overflow: ["overflow-x", "overflow-y"],
  // Tailwind text-size utilities also set line-height, so a later
  // font-size class removes an earlier leading class (twMerge parity,
  // oracle-verified: "leading-none text-sm" -> "text-sm").
  "font-size": ["leading"],
  scale: ["scale-x", "scale-y"],
  translate: ["translate-x", "translate-y"],
  "flex-value": ["flex-basis"],
};

function parseToken(token: string): { mods: string; base: string } {
  let depth = 0;
  let split = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    else if (ch === ":" && depth === 0) split = i;
  }
  if (split === -1) return { mods: "", base: token };
  return { mods: token.slice(0, split + 1), base: token.slice(split + 1) };
}

/** Merge a class string the way twMerge does for this codebase's corpus. */
export function cnMerge(classString: string): string {
  const tokens = classString.split(/\s+/).filter(Boolean);
  const survivors: Array<{ token: string; mods: string; group: string }> = [];
  for (const token of tokens) {
    const { mods, base } = parseToken(token);
    const group = classify(base) ?? `u:${base}`;
    const removes = new Set([group, ...(CONFLICTS[group] ?? [])]);
    for (let i = survivors.length - 1; i >= 0; i--) {
      const s = survivors[i];
      if (s.mods === mods && removes.has(s.group)) survivors.splice(i, 1);
    }
    survivors.push({ token, mods, group });
  }
  return survivors.map((s) => s.token).join(" ");
}

/** Exported for the corpus coverage test: does this token classify? */
export function cnClassifies(token: string): boolean {
  return classify(parseToken(token).base) !== null;
}
