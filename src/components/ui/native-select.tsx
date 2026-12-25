"use client";

// Native <select> replacement for settings/trends controls (ADR-0028
// addendum): the Radix Select primitive cost an 18.3KB gz shared chunk
// (8875) on routes whose only selects are simple value pickers. A
// native select needs no JS library at all, is keyboard/screen-reader
// accessible by platform default, and mirrors the Radix trigger's
// brand styling. The voice agent keeps Radix Select inside its lazy
// chunk (richer interaction there, already off First Load).
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type NativeSelectOption = { value: string; label: string };

export function NativeSelect({
  value,
  onValueChange,
  options,
  ariaLabel,
  className,
  placeholder,
  disabled,
  id,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: ReadonlyArray<NativeSelectOption>;
  ariaLabel: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <select
        id={id}
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
        className="border-brand-line text-brand-pine focus-visible:border-brand-teal focus-visible:ring-brand-teal/30 aria-invalid:ring-destructive/20 aria-invalid:border-destructive flex h-10 w-full appearance-none items-center gap-2 rounded-md border bg-card px-3 py-2 pr-9 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 opacity-50"
      />
    </div>
  );
}
