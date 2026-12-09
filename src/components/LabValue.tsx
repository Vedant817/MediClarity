"use client";

// P4 T4.4 — a lab value shown in the unit the lab printed, with an explicit
// toggle to the SI/UCUM form. The default is always the printed form.

import { useState } from "react";

import { labDisplayOptions, type LabDisplayInput } from "@/lib/lab-display";

type Props = LabDisplayInput & { className?: string };

export default function LabValue({ className, ...lab }: Props) {
  const [si, setSi] = useState(false);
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
          onClick={() => setSi((current) => !current)}
          aria-pressed={si}
          aria-label={si ? "Show the unit the lab printed" : "Show the value in SI units"}
          title={si ? "Show the unit the lab printed" : "Show the value in SI units"}
          className="ml-2 rounded border border-slate-300 px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-600 hover:bg-slate-100"
        >
          {si ? "printed" : "SI"}
        </button>
      ) : null}
    </span>
  );
}
