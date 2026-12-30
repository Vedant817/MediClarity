"use client";

// Lazy Markdown for client surfaces (chat, reports): react-markdown +
// remark-gfm (~42kB gz) only load when content actually renders, instead
// of weighing every visitor's first load. Falls back to plain pre-wrapped
// text while the chunk loads (AI summaries read fine unstyled briefly).
import { Suspense, lazy, memo } from "react";
import { cn } from "@/lib/utils";

const MarkdownImpl = lazy(() => import("@/components/Markdown"));

export default memo(function MarkdownLazy({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <Suspense
      fallback={
        <div className={cn("min-w-0 break-words", className)}>
          <p className="whitespace-pre-wrap break-words">{children}</p>
        </div>
      }
    >
      <MarkdownImpl className={className}>{children}</MarkdownImpl>
    </Suspense>
  );
});
