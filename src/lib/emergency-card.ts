/**
 * F09 emergency-card view builder (ADR-0051): pure composition of
 * the owner-confirmed card with live-derived confirmed medications.
 * Staleness and unknowns are explicit — missing data renders as
 * unknown, never as absence of risk. No rendering exists yet.
 */

export type EmergencyCardDoc = {
  _id: unknown;
  userId: string;
  profileId?: unknown;
  allergies?: Array<{ printedText: string; confirmedAt?: Date | null }>;
  emergencyContact?: { name?: string; relationship?: string; phonePrintedText?: string } | null;
  clinicianContact?: { name?: string; phonePrintedText?: string } | null;
  notesPrintedText?: string | null;
  confirmedAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
};

export type ConfirmedMedSummary = {
  name: string;
  dose?: string | null;
  frequency?: string | null;
  confirmedAt?: Date | null;
  updatedAt?: Date | null;
  createdAt?: Date | null;
};

export function buildEmergencyCardView(
  card: EmergencyCardDoc,
  confirmedMeds: ConfirmedMedSummary[],
) {
  const confirmedAtMs = new Date(card.confirmedAt).getTime();
  const staleMedications = confirmedMeds.some((med) => {
    const stamp = med.confirmedAt ?? med.updatedAt ?? med.createdAt;
    return stamp ? new Date(stamp).getTime() > confirmedAtMs : false;
  });
  const unknowns: string[] = [];
  if (!card.allergies || card.allergies.length === 0) unknowns.push("allergies (none recorded)");
  if (!card.emergencyContact?.name?.trim() || !card.emergencyContact?.phonePrintedText?.trim()) {
    unknowns.push("emergency contact");
  }
  if (!card.clinicianContact?.name?.trim()) unknowns.push("clinician or hospital contact");
  if (confirmedMeds.length === 0) unknowns.push("current confirmed medications (none on file)");

  return {
    id: String(card._id),
    profileId: card.profileId ? String(card.profileId) : null,
    confirmedAt: new Date(card.confirmedAt).toISOString(),
    allergies: (card.allergies ?? []).map((a) => ({
      printedText: a.printedText,
      confirmedAt: a.confirmedAt ? new Date(a.confirmedAt).toISOString() : null,
      source: "owner-confirmed",
    })),
    emergencyContact: card.emergencyContact ?? null,
    clinicianContact: card.clinicianContact ?? null,
    notesPrintedText: card.notesPrintedText ?? null,
    medications: confirmedMeds.map((m) => ({
      name: m.name,
      dose: m.dose ?? null,
      frequency: m.frequency ?? null,
      source: "confirmed-medications",
      confirmedAt: m.confirmedAt ? new Date(m.confirmedAt).toISOString() : null,
    })),
    staleMedications,
    staleWarning: staleMedications
      ? "Medications changed after this card was confirmed — review and re-confirm."
      : null,
    unknowns,
    disclaimer:
      "Owner-confirmed information only. In an emergency call your local emergency number (112 in India) — this card is not emergency dispatch.",
  };
}
