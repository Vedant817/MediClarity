"use client";

// Landing hero copy with Hindi toggle (Goal 7/7): English default,
// Hindi when the visitor chose हिंदी (see LanguageToggle).
import { HINDI_COPY } from "@/lib/i18n-hi";
import { useHindi } from "@/components/LanguageToggle";

export default function HeroCopy() {
  const hindi = useHindi();
  return (
    <>
      <p className="mb-5 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-brand-teal">
        {hindi ? HINDI_COPY.heroKicker : "For the tests you repeat"}
      </p>
      <h1 className="max-w-3xl text-5xl font-semibold leading-[.98] tracking-[-0.045em] sm:text-6xl lg:text-7xl">
        {hindi ? HINDI_COPY.heroTitle : "Extract. Trend. Share with your doctor."}
      </h1>
      <p className="mt-7 max-w-2xl text-lg leading-8 text-brand-ink-soft">
        {hindi
          ? HINDI_COPY.heroSub
          : "Upload a lab PDF or a phone photo — MediClarity extracts every result with the range your lab printed and a link back to its source, charts trends across retests, and prepares a clean summary or printable doctor packet to share."}
      </p>
      <ol className="mt-6 flex max-w-2xl flex-wrap gap-x-6 gap-y-2 text-sm font-medium text-brand-pine">
        <li>
          <span className="mr-2 font-mono text-brand-teal">1</span>
          {hindi ? HINDI_COPY.heroStep1 : "Extract — PDF or photo, source-linked"}
        </li>
        <li>
          <span className="mr-2 font-mono text-brand-teal">2</span>
          {hindi ? HINDI_COPY.heroStep2 : "Trend — every retest, one chart"}
        </li>
        <li>
          <span className="mr-2 font-mono text-brand-teal">3</span>
          {hindi ? HINDI_COPY.heroStep3 : "Share — expiring link or doctor packet"}
        </li>
      </ol>
    </>
  );
}
