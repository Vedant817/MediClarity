// Server-only clinic timezone resolution (Goal 7 perf): the pure slot
// helpers in appointment-slot.ts stay client-safe (no env/zod imports);
// server entry points pass this configured zone explicitly.
import { serverEnv } from "./env.ts";
import { DEFAULT_CLINIC_TIME_ZONE } from "./appointment-slot.ts";

export function configuredClinicTimeZone(): string {
  return serverEnv.APPOINTMENT_TIME_ZONE?.trim() || DEFAULT_CLINIC_TIME_ZONE;
}
