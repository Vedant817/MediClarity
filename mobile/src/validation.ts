/**
 * Sign-up username rules (F-SU-67): Clerk's username configuration requires
 * at least 4 characters from a restricted charset, and an all-numeric
 * handle is rejected here first so the user gets a readable error instead
 * of a raw Clerk failure. Returns an error message, or null when valid.
 * Callers trim before validating.
 */
export function validateUsername(handle: string): string | null {
  if (handle.length < 4) return "Choose a username with at least 4 characters.";
  if (!/^[A-Za-z0-9_-]+$/.test(handle)) {
    return "Use only letters, numbers, underscores (_), or hyphens (-).";
  }
  if (/^\d+$/.test(handle)) {
    return "Username cannot be only numbers — include at least one letter.";
  }
  return null;
}
