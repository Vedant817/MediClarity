"use client";

// P4 T4.4 — a lab value shown in the unit the lab printed, with an explicit
// toggle to the SI/UCUM form. The default is always the printed form.

import { useState } from "react";

import { labDisplayOptions, type LabDisplayInput } from "@/lib/lab-display";

type Props = LabDisplayInput & { className?: string };

export default function LabValue({ className, ...lab }: Props) {
  const [si, setSi] = useState(false);
  const corrected = (lab.correctionCount ?? 0) > 0 || lab.confidence === "corrected";
  const options = labDisplayOptions(lab);
  const form = si && options.canToggle ? options.si : options.printed;
  const unit = form.unit ? ` ${form.unit}` : "";

  return (
    <span className={className}>
      <span className="font-mono">
        {form.value}
        {unit}
      </span>
      {options.canToggle ? (
        <button
          type="button"
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          onKeyUp={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          onClick={(event) => {
            // LabValue is rendered inside the reports row's source-toggle
            // control; toggling SI must not also toggle the source panel.
            event.stopPropagation();
            setSi((current) => !current);
          }}
          aria-pressed={si}
          aria-label={
            si
              ? corrected
                ? "Show the corrected value"
                : "Show the unit the lab printed"
              : "Show the value in SI units"
          }
          title={
            si
              ? corrected
                ? "Show the corrected value"
                : "Show the unit the lab printed"
              : "Show the value in SI units"
          }
          className="ml-2 rounded border border-brand-line px-1 text-[10px] font-semibold uppercase tracking-wide text-brand-muted hover:bg-muted"
        >
          {si ? "printed" : "SI"}
        </button>
      ) : null}
    </span>
  );
}
