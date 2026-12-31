"use client";

/**
 * F01 profile switcher (Stage 4 groundwork).
 *
 * Driven entirely by GET /api/subjects/accessible (server truth):
 * owned profiles + live granted subjects. Renders nothing when the
 * family vault flag is off (the endpoint 404s feature_disabled).
 * The active person is always visible; switching persists the
 * choice, clears session-scoped caches, and reloads so no stale
 * cross-subject state or late response can flash the previous
 * person's records. The server re-authorizes ?profile= on every
 * request — this control holds no authority of its own.
 */
import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { getStoredSubjectProfileId, setStoredSubjectProfileId } from "@/lib/active-subject";

type AccessibleSubject = {
  profileId: string;
  displayName: string;
  relation: string;
  isMinor: boolean;
  viaGrant: boolean;
  access: "owner" | "read";
  grantExpiresAt: string | null;
};

let cachedSubjects: AccessibleSubject[] | null = null;

export default function SubjectSwitcher() {
  const [subjects, setSubjects] = useState<AccessibleSubject[] | null>(cachedSubjects);
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/subjects/accessible", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const list = (data?.subjects ?? []) as AccessibleSubject[];
        cachedSubjects = list;
        setSubjects(list);
        const stored = getStoredSubjectProfileId();
        const self = list.find((s) => s.relation === "self");
        const fallback = self?.profileId ?? list[0]?.profileId ?? null;
        setActiveId(stored && list.some((s) => s.profileId === stored) ? stored : fallback);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (!subjects || subjects.length === 0) return null;
  const active = subjects.find((s) => s.profileId === activeId) ?? subjects[0];

  function switchTo(profileId: string) {
    if (profileId === active.profileId) return;
    setStoredSubjectProfileId(profileId);
    try {
      window.sessionStorage.clear();
    } catch {
      /* ignore */
    }
    window.location.reload();
  }

  return (
    <div className="border-b px-4 py-3" aria-label="Active person">
      <p className="mb-1 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-brand-muted">
        <Users className="h-3.5 w-3.5" aria-hidden />
        Viewing records for
      </p>
      {subjects.length === 1 ? (
        <p className="text-sm font-medium">
          {active.displayName}
          {active.viaGrant && (
            <span className="ml-2 rounded-full border border-brand-line px-1.5 py-0.5 text-[10px] text-brand-muted">
              shared with you
            </span>
          )}
        </p>
      ) : (
        <label className="sr-only" htmlFor="subject-switcher">
          Person whose records you are viewing
        </label>
      )}
      {subjects.length > 1 && (
        <select
          id="subject-switcher"
          aria-label="Person whose records you are viewing"
          value={active.profileId}
          onChange={(event) => switchTo(event.target.value)}
          className="w-full rounded-md border border-brand-line bg-background px-2 py-1.5 text-sm"
        >
          {subjects.map((subject) => (
            <option key={subject.profileId} value={subject.profileId}>
              {subject.displayName} ({subject.relation})
              {subject.viaGrant ? " — shared with you" : ""}
            </option>
          ))}
        </select>
      )}
      {active.isMinor && <p className="mt-1 text-[11px] text-brand-muted">Minor profile</p>}
    </div>
  );
}
