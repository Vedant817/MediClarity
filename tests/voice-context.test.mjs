import assert from "node:assert/strict";
import test from "node:test";
import {
  compactVoiceContext,
  MAX_COMPACTED_CONTEXT_BYTES,
} from "../src/lib/patient-context-compact.ts";

test("compactVoiceContext keeps oversized records under 56 KiB while preserving critical facts", () => {
  const oversized = {
    generatedAt: "2026-12-28T00:00:00.000Z",
    displayName: "Asha Rao",
    preferences: { locale: "en-IN", regionProfile: "IN", dateFormat: "DD/MM/YYYY" },
    recentReports: Array.from({ length: 8 }, (_, i) => ({
      summary: `Report ${i} summary. ` + "Finding details on lab rows. ".repeat(160),
      reportDate: `2026-12-0${8 - i}T00:00:00.000Z`,
      sourceLab: "Apollo Diagnostics",
    })),
    recentLabs: Array.from({ length: 100 }, (_, i) => ({
      test: i === 0 ? "Potassium" : `Analyte ${i}`,
      value: i === 0 ? 6.4 : 10 + i,
      unit: i === 0 ? "mmol/L" : "mg/dL",
      referenceRange: { min: 3.5, max: 5.1 },
      flag: i === 0 ? "critical" : i < 10 ? "high" : "normal",
      date: "2026-12-08T00:00:00.000Z",
    })),
    recordCounts: { reportCount: 42, labCount: 512, medicationCount: 60, appointmentCount: 30 },
    medicationHistory: Array.from({ length: 50 }, (_, i) => ({
      name: `Medication History Item ${i} Extended Name`,
      dose: "500 mg",
      frequency: "twice daily after meals",
      startDate: "2025-01-01T00:00:00.000Z",
      endDate: i === 0 ? null : "2025-06-01T00:00:00.000Z",
      status: i === 0 ? "active" : "stopped",
    })),
    activeMedications: [
      {
        name: "Metformin XR",
        dose: "500 mg",
        frequency: "once daily",
        startDate: "2025-01-01T00:00:00.000Z",
      },
    ],
    appointmentHistory: Array.from({ length: 20 }, (_, i) => ({
      providerName: `Dr. Long Specialist Name ${i}`,
      specialty: "Internal Medicine",
      appointmentType: "Follow-up consultation",
      date: `2026-01-${String(i + 1).padStart(2, "0")}`,
      time: "10:30",
      status: "completed",
    })),
    upcomingAppointments: [
      {
        providerName: "Dr. Rao",
        specialty: "Endocrinology",
        appointmentType: "Review",
        date: "2027-01-15",
        time: "09:00",
      },
    ],
  };

  const beforeBytes = Buffer.byteLength(JSON.stringify(oversized), "utf8");
  assert.ok(beforeBytes > MAX_COMPACTED_CONTEXT_BYTES, `expected > 56 KiB, got ${beforeBytes}`);

  const compacted = compactVoiceContext(oversized);
  const afterBytes = Buffer.byteLength(JSON.stringify(compacted), "utf8");
  assert.ok(afterBytes <= MAX_COMPACTED_CONTEXT_BYTES, `expected <= 56 KiB, got ${afterBytes}`);

  // Preserves exact counts, active medications, upcoming appointments, and critical lab.
  assert.deepEqual(compacted.recordCounts, oversized.recordCounts);
  assert.equal(compacted.activeMedications[0]?.name, "Metformin XR");
  assert.equal(compacted.upcomingAppointments[0]?.providerName, "Dr. Rao");
  assert.ok(
    compacted.recentLabs.some((lab) => lab.test === "Potassium" && lab.flag === "critical"),
  );
  // Does not mutate caller object.
  assert.equal(oversized.recentReports.length, 8);
});
