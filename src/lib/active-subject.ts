/**
 * F01 active-subject persistence (client-side groundwork for the
 * profile switcher). The selected profile id is stored locally and
 * appended as ?profile= on subject-scoped reads; the SERVER always
 * re-resolves and re-authorizes it (resolveSubject) — this storage
 * is a UI preference, never a credential.
 */
export const ACTIVE_SUBJECT_KEY = "medi_active_subject_profile";

export function getStoredSubjectProfileId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(ACTIVE_SUBJECT_KEY);
    return value && /^[0-9a-fA-F]{24}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function setStoredSubjectProfileId(profileId: string | null): void {
  try {
    if (profileId) window.localStorage.setItem(ACTIVE_SUBJECT_KEY, profileId);
    else window.localStorage.removeItem(ACTIVE_SUBJECT_KEY);
  } catch {
    /* storage unavailable (private mode): switch simply does not persist */
  }
}

/** Append the active subject to a fetch URL when one is stored. */
export function withSubjectParam(url: string): string {
  const profileId = getStoredSubjectProfileId();
  if (!profileId) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}profile=${encodeURIComponent(profileId)}`;
}
