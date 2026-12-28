// Scheduling benchmark: clinic-timezone logic vs the naive alternatives.
//
//   node --experimental-strip-types scripts/benchmarks/benchmark-scheduling.mjs
//
// Accuracy: over random instants, how often a naive UTC date agrees with the
// clinic (Asia/Kolkata) date. Latency: the cached Intl formatters vs building
// one per call (the previous implementation).

import {
  appointmentDateInTimeZone,
  appointmentTimeInTimeZone,
  isAppointmentSlotPast,
} from "../../src/lib/appointment-slot.ts";

const TIME_ZONE = "Asia/Kolkata";
const SAMPLES = 50_000;
const start = Date.UTC(2025, 0, 1);
const span = 3 * 365 * 86_400_000;
const instants = Array.from(
  { length: SAMPLES },
  (_, index) => new Date(start + ((index * 2_654_435_761) % span)),
);

// --- Accuracy ---------------------------------------------------------------
// Alternative A: the naive baseline many backends use - the UTC date.
const utcMismatches = instants.filter(
  (instant) => instant.toISOString().slice(0, 10) !== appointmentDateInTimeZone(instant, TIME_ZONE),
).length;

// Alternative B: parse the slot as UTC instead of the clinic's wall clock.
const slotRows = instants.slice(0, 5000).map((instant, index) => {
  const date = appointmentDateInTimeZone(instant, TIME_ZONE);
  const time = String(index % 24).padStart(2, "0") + ":00";
  const naivePast = new Date(`${date}T${time}:00Z`).valueOf() < instant.valueOf();
  const clinicPast = isAppointmentSlotPast(date, time, instant, TIME_ZONE);
  return naivePast !== clinicPast;
});
const slotMismatches = slotRows.filter(Boolean).length;

// --- Latency ----------------------------------------------------------------
function time(label, fn, iterations = 200_000) {
  for (let index = 0; index < 1000; index += 1) fn(index);
  const began = performance.now();
  for (let index = 0; index < iterations; index += 1) fn(index);
  return {
    label,
    iterations,
    usPerOp: Number((((performance.now() - began) / iterations) * 1000).toFixed(3)),
  };
}

const instant = new Date();
const cached = time("clinic date, cached formatter", () =>
  appointmentDateInTimeZone(instant, TIME_ZONE),
);
const perCall = time("clinic date, formatter per call", () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type) => parts.find((entry) => entry.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
});
const clock = time("clinic time", () => appointmentTimeInTimeZone(instant, TIME_ZONE));

console.table([
  {
    check: "date: clinic vs UTC baseline",
    disagreements: utcMismatches,
    rate: `${((utcMismatches / SAMPLES) * 100).toFixed(1)}% of ${SAMPLES}`,
    decision: "KEEP clinic time; DISCARD UTC date",
  },
  {
    check: "slot past: clinic vs UTC parse",
    disagreements: slotMismatches,
    rate: `${((slotMismatches / 5000) * 100).toFixed(1)}% of 5000`,
    decision: "KEEP clinic clock; DISCARD UTC parse",
  },
]);
console.table([
  cached,
  perCall,
  clock,
  {
    label: "formatter-per-call speedup",
    iterations: "-",
    usPerOp: `${(perCall.usPerOp / cached.usPerOp).toFixed(1)}x slower`,
  },
]);
