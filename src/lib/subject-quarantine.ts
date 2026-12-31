/**
 * F01 quarantine migration (Stage 4): legacy records whose subject
 * cannot be proven are quarantined — hidden from subject-scoped
 * reads — until the account owner assigns them a profile. Nothing
 * is deleted or silently attributed to self: single-subject
 * accounts never quarantine (every record provably belongs to the
 * only person), and already-bound records are untouched.
 *
 * Ambiguity rules (owner account with >1 profile):
 * - Trend annotations: the annotation's series appears under more
 *   than one subject, or only under a non-self subject (pre-binding
 *   annotations were written against the account, not a profile).
 * - Manual medications without profileId: subject unprovable.
 * - Legacy conversations (profileId null): quarantined unless all
 *   evidence refs resolve to self-subject labs only.
 */
import Conversation from "@/models/conversation";
import LabResult from "@/models/labResult";
import Medication from "@/models/medication";
import Profile from "@/models/profile";
import TrendAnnotation from "@/models/trendAnnotation";
import { seriesKeyOf } from "./trend-series.ts";
import { ensureSelfSubject } from "./subject.ts";

export type QuarantineKind = "annotation" | "medication" | "conversation";

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function subjectKeyOf(profileId: unknown, selfProfileId: string): string {
  if (profileId == null) return "self";
  const pid = String(profileId);
  return pid === selfProfileId ? "self" : pid;
}

export type QuarantineScanResult = {
  multiSubject: boolean;
  annotations: { quarantined: number; total: number };
  medications: { quarantined: number; total: number };
  conversations: { quarantined: number; total: number };
};

export async function scanSubjectQuarantine(userId: string): Promise<QuarantineScanResult> {
  const { selfProfile } = await ensureSelfSubject(userId);
  const selfProfileId = String(selfProfile._id);
  const profileCount = await Profile.countDocuments({ ownerUserId: userId });
  const multiSubject = profileCount > 1;

  // --- Trend annotations -------------------------------------------------
  const annotations = await TrendAnnotation.find({ userId })
    .select("seriesKey profileId subjectQuarantined")
    .lean();
  let annotationsQuarantined = 0;
  if (multiSubject && annotations.length > 0) {
    const labs = await LabResult.find({ userId })
      .select("canonicalName test unit ucumUnit loinc localCode profileId")
      .limit(5000)
      .lean();
    const subjectsBySeries = new Map<string, Set<string>>();
    for (const lab of labs) {
      const key = seriesKeyOf({
        canonicalName: lab.canonicalName,
        test: lab.test,
        unit: lab.unit ?? null,
        ucumUnit: (lab as { ucumUnit?: string }).ucumUnit ?? null,
        loinc: lab.loinc ?? null,
        localCode: lab.localCode ?? null,
      });
      const set = subjectsBySeries.get(key) ?? new Set<string>();
      set.add(subjectKeyOf(lab.profileId ?? null, selfProfileId));
      subjectsBySeries.set(key, set);
    }
    for (const annotation of annotations) {
      if (annotation.profileId) continue; // already bound
      const subjects = subjectsBySeries.get(annotation.seriesKey);
      // Ambiguous when: unknown series, multiple subjects, or the only
      // subject(s) are not provably self.
      const subjectList = subjects ? [...subjects] : [];
      const provablySelf = subjectList.length === 1 && subjectList[0] === "self";
      if (!provablySelf && annotation.subjectQuarantined !== true) {
        await TrendAnnotation.updateOne(
          { _id: annotation._id },
          { $set: { subjectQuarantined: true } },
        );
        annotationsQuarantined += 1;
      } else if (annotation.subjectQuarantined === true) {
        annotationsQuarantined += 1;
      }
    }
  } else {
    annotationsQuarantined = annotations.filter((a) => a.subjectQuarantined === true).length;
  }

  // --- Manual medications --------------------------------------------------
  const manualMeds = await Medication.find({ userId, source: "manual", profileId: null })
    .select("_id subjectQuarantined")
    .lean();
  let medicationsQuarantined = manualMeds.filter((m) => m.subjectQuarantined === true).length;
  if (multiSubject) {
    for (const med of manualMeds) {
      if (med.subjectQuarantined === true) continue;
      await Medication.updateOne({ _id: med._id }, { $set: { subjectQuarantined: true } });
      medicationsQuarantined += 1;
    }
  }

  // --- Legacy conversations --------------------------------------------------
  const conversations = await Conversation.find({ userId, profileId: null })
    .select("_id messages subjectQuarantined")
    .lean();
  let conversationsQuarantined = conversations.filter((c) => c.subjectQuarantined === true).length;
  if (multiSubject) {
    for (const thread of conversations) {
      if (thread.subjectQuarantined === true) continue;
      const evidenceLabIds: string[] = [];
      for (const message of thread.messages ?? []) {
        const evidence = (message as { evidence?: unknown }).evidence;
        if (!Array.isArray(evidence)) continue;
        for (const entry of evidence) {
          const labId = (entry as { labId?: unknown })?.labId;
          if (typeof labId === "string" && OBJECT_ID_RE.test(labId)) evidenceLabIds.push(labId);
        }
      }
      let provablySelf = evidenceLabIds.length > 0;
      if (evidenceLabIds.length > 0) {
        const labs = await LabResult.find({ _id: { $in: evidenceLabIds }, userId })
          .select("profileId")
          .lean();
        const subjects = new Set(labs.map((l) => subjectKeyOf(l.profileId ?? null, selfProfileId)));
        // Missing labs (deleted) cannot prove self either.
        provablySelf =
          labs.length === evidenceLabIds.length && subjects.size === 1 && subjects.has("self");
      }
      if (!provablySelf) {
        await Conversation.updateOne({ _id: thread._id }, { $set: { subjectQuarantined: true } });
        conversationsQuarantined += 1;
      }
    }
  }

  return {
    multiSubject,
    annotations: { quarantined: annotationsQuarantined, total: annotations.length },
    medications: { quarantined: medicationsQuarantined, total: manualMeds.length },
    conversations: { quarantined: conversationsQuarantined, total: conversations.length },
  };
}

export async function listSubjectQuarantine(userId: string) {
  const [annotations, medications, conversations] = await Promise.all([
    TrendAnnotation.find({ userId, subjectQuarantined: true })
      .select("_id seriesKey day text createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    Medication.find({ userId, subjectQuarantined: true })
      .select("_id name status source createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    Conversation.find({ userId, subjectQuarantined: true })
      .select("_id sessionId kind updatedAt")
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean(),
  ]);
  return {
    annotations: annotations.map((a) => ({
      kind: "annotation" as const,
      id: String(a._id),
      label: a.seriesKey,
      detail: { day: a.day ?? null, textPreview: String(a.text ?? "").slice(0, 120) },
      createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : null,
    })),
    medications: medications.map((m) => ({
      kind: "medication" as const,
      id: String(m._id),
      label: m.name,
      detail: { status: m.status ?? null, source: m.source ?? null },
      createdAt: m.createdAt ? new Date(m.createdAt).toISOString() : null,
    })),
    conversations: conversations.map((c) => ({
      kind: "conversation" as const,
      id: String(c._id),
      label: c.sessionId ?? "chat thread",
      detail: { conversationKind: c.kind ?? null },
      createdAt: c.updatedAt ? new Date(c.updatedAt).toISOString() : null,
    })),
  };
}

export type AssignResult =
  | { ok: true; kind: QuarantineKind; id: string; profileId: string }
  | { ok: false; code: "NOT_FOUND" | "PROFILE_NOT_FOUND" };

/**
 * Assign a quarantined record to a profile the caller owns ("self"
 * resolves to the caller's self profile). Clears quarantine.
 */
export async function assignQuarantinedRecord(
  userId: string,
  kind: QuarantineKind,
  id: string,
  requestedProfileId: string,
): Promise<AssignResult> {
  if (!OBJECT_ID_RE.test(id)) return { ok: false, code: "NOT_FOUND" };
  const { selfProfile } = await ensureSelfSubject(userId);
  let targetProfileId: string;
  if (requestedProfileId === "self") {
    targetProfileId = String(selfProfile._id);
  } else {
    if (!OBJECT_ID_RE.test(requestedProfileId)) return { ok: false, code: "PROFILE_NOT_FOUND" };
    const profile = await Profile.findOne({ _id: requestedProfileId, ownerUserId: userId }).select(
      "_id",
    );
    if (!profile) return { ok: false, code: "PROFILE_NOT_FOUND" };
    targetProfileId = String(profile._id);
  }

  const model =
    kind === "annotation" ? TrendAnnotation : kind === "medication" ? Medication : Conversation;
  const updated = await model.findOneAndUpdate(
    { _id: id, userId, subjectQuarantined: true },
    { $set: { profileId: targetProfileId, subjectQuarantined: false } },
    { new: true },
  );
  if (!updated) return { ok: false, code: "NOT_FOUND" };
  return { ok: true, kind, id: String(updated._id), profileId: targetProfileId };
}
