import { logger } from "@/lib/logger";
import { auth } from "@clerk/nextjs/server";
import { AIMessage, HumanMessage, SystemMessage } from "@langchain/core/messages";
import { NextResponse } from "next/server";
import connectDB from "@/lib/db";
import { AiProviderKilledError, getLLM, isAiTaskKilled, llmContentToText } from "@/lib/llm";
import { AiBudgetExceededError, AiConsentWithdrawnError, consumeAiBudget } from "@/lib/ai-budget";
import { rateLimit } from "@/lib/rate-limit";
import { clinicClock } from "@/lib/appointment-slot";
import { configuredClinicTimeZone } from "@/lib/clinic-timezone.server";
import { DIAGNOSIS_REFUSAL } from "@/lib/chat-safety";
import {
  classifyRecordChat,
  compactChatHistory,
  EMERGENCY_REPLY,
  formatConversationHistorySection,
  formatCorrectedValuesSection,
  OUT_OF_SCOPE_REPLY,
  RECORD_CHAT_DISCLAIMER,
  systemPromptFor,
} from "@/lib/record-chat";
import {
  buildReportCatalog,
  formatScopedRecordContext,
  selectReports,
  // grounding list
} from "@/lib/record-retrieval";
import { recordSources } from "@/lib/record-sources";
import { buildRecordEvidence, type RecordCoverage } from "@/lib/record-evidence";
import { runTool, selectTools } from "@/lib/record-tools";
import {
  profileMatchesSubject,
  resolveSubject,
  subjectMongoFilter,
  SubjectAccessError,
} from "@/lib/subject";
import { tenantRepos } from "@/server/repositories";
import { featureDisabledResponse, isFeatureEnabled } from "@/lib/features";
import {
  acquireChatTurnClaim,
  completeChatTurnClaim,
  releaseChatTurnClaim,
} from "@/lib/chat-turn-claim";

export const runtime = "nodejs";

const conversationKind = "records-chat";
const disclaimer = RECORD_CHAT_DISCLAIMER;

export async function POST(req: Request) {
  if (!isFeatureEnabled("recordChat")) return featureDisabledResponse("recordChat");
  // Idempotency claim held by this request (set below once claimed); the
  // outer catch releases it so a failed turn can be retried cleanly.
  let turnClaimKey: { userId: string; clientId: string } | null = null;
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const {
      sessionId,
      userMessage,
      endSession,
      clientMessageId: rawClientMessageId,
    } = body as {
      sessionId?: unknown;
      userMessage?: unknown;
      endSession?: unknown;
      clientMessageId?: unknown;
    };
    // Stable client turn id for reconnect dedupe (web pending-send recovery).
    // Shape-validated strictly; anything else is ignored (legacy clients).
    const clientMessageId =
      typeof rawClientMessageId === "string" && /^[A-Za-z0-9-]{16,64}$/.test(rawClientMessageId)
        ? rawClientMessageId
        : undefined;
    // AI02: explicit report-picker scope. Malformed entries are dropped;
    // the survivors are intersected with owned reports below.
    const rawReportIds = (body as { reportIds?: unknown }).reportIds;
    const requestedReportIds = Array.isArray(rawReportIds)
      ? rawReportIds
          .filter((v): v is string => typeof v === "string" && /^[0-9a-fA-F]{24}$/.test(v))
          .slice(0, 10)
      : [];
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 128) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    // N11: deterministic emergency/diagnosis check runs BEFORE rate limiting or DB lookups.
    if (!endSession && typeof userMessage === "string" && userMessage.trim()) {
      const earlyRoute = classifyRecordChat(userMessage);
      if (earlyRoute.kind === "emergency" || earlyRoute.kind === "diagnosis") {
        const safeReply =
          earlyRoute.kind === "emergency"
            ? EMERGENCY_REPLY
            : `${DIAGNOSIS_REFUSAL}\n\n${disclaimer}`;
        let conversationId: unknown = undefined;
        // Always return the safe 112/refusal reply; rate-limit only the best-effort DB write.
        const persistLimit = rateLimit(`chat-safety:${userId}`, {
          capacity: 10,
          refillPerMinute: 10,
        });
        if (persistLimit.ok) {
          try {
            await connectDB();
            const timestamp = new Date();
            const existing = await tenantRepos(userId).conversations.findOne({
              userId,
              kind: conversationKind,
              sessionId,
            });
            if (existing) {
              conversationId = existing._id;
              await tenantRepos(userId).conversations.updateOne(
                { _id: existing._id, userId },
                {
                  $push: {
                    messages: {
                      $each: [
                        {
                          role: "user",
                          content: userMessage.trim().slice(0, 2000),
                          timestamp,
                          ...(clientMessageId ? { clientId: clientMessageId } : {}),
                        },
                        { role: "assistant", content: safeReply, timestamp },
                      ],
                      $slice: -200,
                    },
                  },
                  $set: { updatedAt: timestamp },
                },
              );
            }
          } catch {
            // Best-effort persistence only: never block 112/refusal guidance on DB errors.
          }
        }
        return NextResponse.json({ reply: safeReply, conversationId, sources: [], tools: [] });
      }
    }

    const limit = rateLimit(`chat:${userId}`, { capacity: 30, refillPerMinute: 30 });
    if (!limit.ok) {
      return NextResponse.json(
        {
          error: "Too many messages. Please wait a moment and try again.",
          code: "RATE_LIMITED",
        },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }

    await connectDB();
    const conversation = await tenantRepos(userId).conversations.findOne({
      userId,
      kind: conversationKind,
      sessionId,
    });
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    if (endSession) {
      return NextResponse.json({ status: "Session ended" });
    }

    if (typeof userMessage !== "string" || !userMessage.trim()) {
      return NextResponse.json({ error: "Missing user message" }, { status: 400 });
    }
    if (userMessage.trim().length > 2000) {
      return NextResponse.json({ error: "Message is too long" }, { status: 400 });
    }

    // F01 subject scope (deny-by-default): the conversation stays the
    // caller's own thread; record reads bind to the resolved subject
    // owner. Medications/appointments have no subject binding yet and
    // are only attached for self/legacy scope.
    let subject: Awaited<ReturnType<typeof resolveSubject>>;
    try {
      const rawProfile = (body as { profileId?: unknown }).profileId;
      subject = await resolveSubject(userId, typeof rawProfile === "string" ? rawProfile : null);
    } catch (error) {
      if (error instanceof SubjectAccessError) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      throw error;
    }
    const dataOwnerId = subject.subjectOwnerUserId;
    const dataRepos = tenantRepos(dataOwnerId);
    const subjFilter = subjectMongoFilter(subject);
    const subjectScoped = Object.keys(subjFilter).length > 0;
    // appointments/medications carry profileId since F01 binding and
    // scope by subjFilter below (no account-kind exclusion).
    const subjectMeta = {
      profileId: subject.subjectProfileId,
      isSelf: subject.isSelf,
      viaGrant: subject.viaGrant,
      access: subject.access,
    };
    // F01 thread binding: a thread bound to another subject can never
    // be continued under this subject (opaque, same as missing), and
    // quarantined legacy threads stay closed until assigned.
    if (
      !profileMatchesSubject(conversation.profileId ?? null, subject) ||
      (subject.vaultEnabled && conversation.subjectQuarantined === true)
    ) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const route = classifyRecordChat(userMessage);

    // Server-side idempotency for automatic resends: atomically claim this
    // client turn id BEFORE any budget spend or inference. A reconnect
    // resend racing the original request either replays the finished reply
    // or gets a reply-less 409 (client keeps the turn pending and resyncs)
    // — never a second inference run or a duplicate persisted pair.
    // Fail-open on claim-store errors: availability beats dedupe there.
    let turnClaimed = false;
    if (clientMessageId) {
      const claim = await acquireChatTurnClaim({ userId, clientId: clientMessageId, sessionId });
      if (claim.outcome === "replay") {
        return NextResponse.json({
          reply: claim.reply,
          conversationId: conversation._id,
          sources: [],
          tools: [],
          idempotentReplay: true,
        });
      }
      if (claim.outcome === "in-progress") {
        // Deliberately NO reply/error text: the client treats reply-less
        // non-OK as network-level and keeps the turn pending for resync
        // instead of resolving it as an error bubble.
        return NextResponse.json({ code: "TURN_IN_PROGRESS" }, { status: 409 });
      }
      turnClaimed = true;
      turnClaimKey = { userId, clientId: clientMessageId };
    }

    const persist = async (
      reply: string,
      sources: Array<{ type: string; label: string; date?: string | null }> = [],
      tools: string[] = [],
      extras?: { evidence?: unknown; coverage?: unknown },
    ) => {
      const timestamp = new Date();
      await tenantRepos(userId).conversations.updateOne(
        { _id: conversation._id, userId },
        {
          $push: {
            messages: {
              $each: [
                {
                  role: "user",
                  content: userMessage.trim(),
                  timestamp,
                  ...(clientMessageId ? { clientId: clientMessageId } : {}),
                },
                {
                  role: "assistant",
                  content: reply,
                  timestamp,
                  ...(sources.length ? { sources } : {}),
                  ...(extras?.evidence ? { evidence: extras.evidence } : {}),
                  ...(extras?.coverage ? { coverage: extras.coverage } : {}),
                },
              ],
              $slice: -200,
            },
          },
          $set: { updatedAt: timestamp },
        },
      );
      if (turnClaimed && clientMessageId) {
        await completeChatTurnClaim({ userId, clientId: clientMessageId, reply });
      }
      return NextResponse.json({
        reply,
        conversationId: conversation._id,
        sources,
        tools,
        evidence: extras?.evidence ?? [],
        coverage: extras?.coverage ?? null,
        ...(subject.vaultEnabled ? { subject: subjectMeta } : {}),
      });
    };

    // Awaited (not returned) so a persistence rejection reaches the outer
    // catch's claim release instead of escaping the try block.
    if (route.kind === "out_of_scope") return await persist(OUT_OF_SCOPE_REPLY);

    const today = clinicClock(new Date(), configuredClinicTimeZone()).date;
    const intent = route.recordIntent;
    const [reportIndex, medications, upcomingAppointments] = await Promise.all([
      route.attachReports
        ? dataRepos.reports
            .find(
              subjectScoped
                ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
                : { userId: dataOwnerId, deletedAt: null },
            )
            .select({ reportDate: 1, createdAt: 1, sourceLab: 1 })
            .sort({ reportDate: -1, createdAt: -1 })
            .limit(100)
            .lean<
              Array<{
                _id: { toString(): string };
                reportDate?: Date;
                createdAt?: Date;
                sourceLab?: string;
              }>
            >()
        : Promise.resolve([]),
      route.attachMeds && isFeatureEnabled("medications")
        ? dataRepos.medications
            .find(
              subjectScoped
                ? { $and: [{ userId: dataOwnerId, status: "active" }, subjFilter] }
                : { userId: dataOwnerId, status: "active" },
            )
            .select({ name: 1, dose: 1, frequency: 1 })
            .sort({ createdAt: -1 })
            .limit(20)
            .lean()
        : Promise.resolve([]),
      route.attachAppointments
        ? dataRepos.appointments
            .find(
              subjectScoped
                ? {
                    $and: [
                      { patientId: dataOwnerId, status: "scheduled", date: { $gte: today } },
                      subjFilter,
                    ],
                  }
                : { patientId: dataOwnerId, status: "scheduled", date: { $gte: today } },
            )
            .select({ providerId: 1, date: 1, time: 1, reason: 1 })
            .sort({ date: 1 })
            .limit(5)
            .lean()
        : Promise.resolve([]),
    ]);
    const catalog = buildReportCatalog(
      reportIndex.map((report) => ({
        id: String(report._id),
        date: "",
        sourceLab: report.sourceLab,
        reportDate: report.reportDate,
        createdAt: report.createdAt,
      })),
    );
    const pickerIds = requestedReportIds.filter((id) =>
      catalog.some((report) => String(report.id) === id),
    );
    const selectedMeta = pickerIds.length
      ? catalog.filter((report) => pickerIds.includes(String(report.id)))
      : selectReports(catalog, intent);
    const selectedIds = selectedMeta.map((report) => report.id);
    const [selectedDocs, labHistory] = await Promise.all([
      selectedIds.length
        ? dataRepos.reports
            .find({ userId: dataOwnerId, _id: { $in: selectedIds } })
            .select({ summary: 1 })
            .lean<Array<{ _id: { toString(): string }; summary?: string }>>()
        : Promise.resolve([]),
      route.attachLabs && (intent.includeLabHistory || selectedIds.length)
        ? dataRepos.labs
            .find(
              // AI02: an explicit picker scope wins over history-wide reads.
              // F01: history-wide reads stay inside the resolved subject.
              pickerIds.length
                ? { userId: dataOwnerId, reportId: { $in: pickerIds } }
                : intent.includeLabHistory
                  ? subjectScoped
                    ? { $and: [{ userId: dataOwnerId }, subjFilter] }
                    : { userId: dataOwnerId }
                  : { userId: dataOwnerId, reportId: { $in: selectedIds } },
            )
            .select({
              reportId: 1,
              canonicalName: 1,
              test: 1,
              value: 1,
              unit: 1,
              ucumUnit: 1,
              refMin: 1,
              refMax: 1,
              flag: 1,
              confidence: 1,
              valueGrounded: 1,
              sourceSpan: 1,
              original: 1,
              normalization: 1,
              date: 1,
            })
            .sort({ date: -1 })
            .limit(intent.includeLabHistory ? 80 : 40)
            .lean()
        : Promise.resolve([]),
    ]);
    // Correction counts (same aggregation as GET /api/reports/[id]): the
    // stored `confidence` tier alone misses rows corrected before it
    // existed, so chat identifies corrected labs by tier OR count.
    const correctionCountByLab = new Map<string, number>();
    if (labHistory.length > 0) {
      const correctionCounts = await dataRepos.labCorrections.aggregate<{
        _id: unknown;
        count: number;
      }>([
        {
          $match: {
            labResultId: { $in: labHistory.map((lab) => lab._id) },
            userId: dataOwnerId,
            state: { $ne: "pending" },
          },
        },
        { $group: { _id: "$labResultId", count: { $sum: 1 } } },
      ]);
      for (const row of correctionCounts) correctionCountByLab.set(String(row._id), row.count);
    }
    // AI01/AI02: evidence for the exact rows placed in context, plus
    // honest coverage (searched vs considered, truncation disclosed).
    const labsLimit = intent.includeLabHistory ? 80 : 40;
    let labsTruncated = labHistory.length >= labsLimit;
    if (labsTruncated) {
      const totalLabs = await dataRepos.labs.countDocuments(
        pickerIds.length
          ? { userId: dataOwnerId, reportId: { $in: pickerIds } }
          : intent.includeLabHistory
            ? subjectScoped
              ? { $and: [{ userId: dataOwnerId }, subjFilter] }
              : { userId: dataOwnerId }
            : { userId: dataOwnerId, reportId: { $in: selectedIds } },
      );
      labsTruncated = totalLabs > labHistory.length;
    }
    const coverage: RecordCoverage = {
      reportsConsidered: reportIndex.length,
      reportsSearched: selectedIds.length,
      labsSearched: labHistory.length,
      truncated: labsTruncated,
    };
    const evidence = buildRecordEvidence(
      labHistory.map((lab) => ({
        ...lab,
        correctionCount: correctionCountByLab.get(String(lab._id)) ?? 0,
      })),
    );
    const catalogById = new Map(catalog.map((report) => [String(report.id), report]));
    const correctedSection = formatCorrectedValuesSection(
      labHistory.map((lab) => {
        const report = lab.reportId ? catalogById.get(String(lab.reportId)) : undefined;
        return {
          canonicalName: lab.canonicalName,
          test: lab.test,
          value: lab.value,
          unit: lab.unit,
          flag: lab.flag,
          confidence: lab.confidence,
          correctionCount: correctionCountByLab.get(String(lab._id)) ?? 0,
          reportLabel: report?.label,
          date: report?.date ?? lab.date,
          original: lab.original,
          normalization: lab.normalization,
        };
      }),
    );
    const summaryById = new Map(
      selectedDocs.map((report) => [String(report._id), report.summary ?? ""]),
    );
    const labsByReport = new Map<string, typeof labHistory>();
    for (const lab of labHistory) {
      const reportId = String(lab.reportId ?? "");
      if (!reportId) continue;
      const list = labsByReport.get(reportId) ?? [];
      list.push(lab);
      labsByReport.set(reportId, list);
    }
    const recordContext = formatScopedRecordContext({
      catalog,
      selected: selectedMeta.map((report) => ({
        ...report,
        summary: summaryById.get(report.id) ?? "",
        labs: (labsByReport.get(report.id) ?? []).map((lab) => ({
          canonicalName: lab.canonicalName,
          test: lab.test,
          value: lab.value,
          unit: lab.unit,
          flag: lab.flag,
          original: lab.original,
          confidence: lab.confidence,
          correctionCount: correctionCountByLab.get(String(lab._id)) ?? 0,
          normalization: lab.normalization,
        })),
      })),
      intent,
      question: userMessage,
      medications: medications.map((medication) => ({
        name: medication.name,
        dose: medication.dose,
        frequency: medication.frequency,
      })),
      upcomingAppointments: upcomingAppointments.map((appointment) => ({
        providerId: appointment.providerId,
        date: appointment.date,
        time: appointment.time,
        reason: appointment.reason,
      })),
      labHistory: intent.includeLabHistory
        ? labHistory.map((lab) => ({
            canonicalName: lab.canonicalName,
            test: lab.test,
            value: lab.value,
            unit: lab.unit,
            flag: lab.flag,
            date: lab.date,
            original: lab.original,
            confidence: lab.confidence,
            correctionCount: correctionCountByLab.get(String(lab._id)) ?? 0,
            normalization: lab.normalization,
          }))
        : undefined,
    });

    // Typed record tools: the deterministic selector chooses at most two,
    // each runs over this user's attached data only, and the formatted output
    // (no ids, no extra rows) is the only thing added to the prompt.
    const toolCalls = selectTools(userMessage, [
      ...new Set(labHistory.map((lab) => lab.canonicalName)),
    ]);
    // Local retrieval reads the user's own report summaries, bounded, and only
    // when a search tool was actually selected.
    let searchDocuments: Array<{
      id: string;
      text: string;
      label: string;
      date: string;
    }> = [];
    if (toolCalls.some((call) => call.id === "search_record")) {
      const rows = await dataRepos.reports
        .find(
          subjectScoped
            ? { $and: [{ userId: dataOwnerId, deletedAt: null }, subjFilter] }
            : { userId: dataOwnerId, deletedAt: null },
        )
        .select({ summary: 1, reportDate: 1, createdAt: 1, sourceLab: 1 })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean<
          Array<{
            _id: { toString(): string };
            summary?: string;
            reportDate?: Date;
            createdAt?: Date;
            sourceLab?: string;
          }>
        >();
      searchDocuments = rows.map((row) => ({
        id: String(row._id),
        text: row.summary ?? "",
        label: row.sourceLab ?? "Report",
        date: new Date(row.reportDate ?? row.createdAt ?? Date.now()).toISOString().slice(0, 10),
      }));
    }
    const toolResults = toolCalls.map((call) =>
      runTool(call, {
        labs: labHistory.map((lab) => ({
          canonicalName: lab.canonicalName,
          value: lab.value,
          unit: lab.unit,
          ucumUnit: lab.ucumUnit,
          refMin: lab.refMin,
          refMax: lab.refMax,
          date: new Date(lab.date).toISOString(),
        })),
        reportCount: catalog.length,
        nextAppointment: upcomingAppointments[0] ?? null,
        medications: medications.map((medication) => ({
          name: medication.name,
          dose: medication.dose,
          frequency: medication.frequency,
        })),
        searchDocuments,
      }),
    );
    const toolOutput = toolResults
      .filter((result) => result !== null)
      .map((result) => `${result.title}:\n${result.lines.map((line) => `- ${line}`).join("\n")}`)
      .join("\n\n");
    const sources = recordSources({
      reports: selectedMeta.map((report) => ({ label: report.label, date: report.date })),
      medicationCount: route.attachMeds ? medications.length : 0,
      appointmentCount: route.attachAppointments ? upcomingAppointments.length : 0,
    });

    // AI03 deterministic factual path: when every selected tool is a
    // records lookup with an exact answer (latest value, last-two
    // comparison, counts, next appointment, active meds), answer from
    // the tool output verbatim — no model call, no budget spend. Any
    // other shape (search_record, mixed, missing tool output) falls
    // through to the model below.
    const DETERMINISTIC_TOOL_IDS = new Set([
      "latest_value",
      "compare_last_two",
      "count_reports",
      "next_appointment",
      "active_medications",
    ]);
    if (
      route.kind === "record" &&
      toolCalls.length > 0 &&
      toolCalls.every((call) => DETERMINISTIC_TOOL_IDS.has(call.id)) &&
      toolResults.every((result) => result !== null)
    ) {
      const deterministicReply = `${toolResults
        .map(
          (result) => `${result!.title}:\n${result!.lines.map((line) => `- ${line}`).join("\n")}`,
        )
        .join("\n\n")}\n\n${disclaimer}`;
      return await persist(
        deterministicReply,
        sources,
        toolCalls.map((call) => call.id),
        {
          evidence,
          coverage,
        },
      );
    }

    if (isAiTaskKilled("chat")) throw new AiProviderKilledError("chat");
    await consumeAiBudget(userId, 1);
    const model = getLLM("chat");
    const history = compactChatHistory(conversation.messages).map((message) =>
      message.role === "assistant"
        ? new AIMessage(message.content)
        : new HumanMessage(message.content),
    );
    const payload =
      route.kind === "general_education"
        ? `GENERAL QUESTION (do not use patient labs):\n${userMessage.trim()}`
        : route.kind === "conversation"
          ? // Conversation-recall turn: repeat the compacted history in the
            // final user message, labeled as conversation content (not
            // record context), so the model answers from what was said
            // earlier instead of the grounding refusal. The system prompt
            // for this kind frames it and forbids inventing record facts.
            `TURN TYPE: conversation\n\nCONVERSATION HISTORY (earlier messages in this conversation only; report them as conversation content, never as lab or report facts):\n${formatConversationHistorySection(conversation.messages) || "(no earlier messages)"}\n\nUSER QUESTION:\n${userMessage.trim()}`
          : `TURN TYPE: ${route.kind}\n\nMEDICAL-RECORD CONTEXT:\n${recordContext}${
              toolOutput
                ? `\n\nRECORD TOOL OUTPUT (exact values from the user's own record; restate, never interpret):\n${toolOutput}`
                : ""
            }${
              // Last before the question: corrected values supersede the
              // pre-correction values still quoted in the ingest summary.
              correctedSection ? `\n\n${correctedSection}` : ""
            }\n\nUSER QUESTION:\n${userMessage.trim()}`;
    const result = await model.invoke([
      new SystemMessage(systemPromptFor(route.kind)),
      ...history,
      new HumanMessage(payload),
    ]);
    let reply = llmContentToText(result.content).trim();
    if (!reply) {
      throw new Error("AI provider returned an empty records-chat response");
    }
    if (!reply.includes(disclaimer)) {
      reply = `${reply}\n\n${disclaimer}`;
    }
    return await persist(
      reply,
      sources,
      toolCalls.map((call) => call.id),
      {
        evidence,
        coverage,
      },
    );
  } catch (error) {
    // Release an uncompleted claim so the turn can be retried: budget,
    // consent, provider and empty-reply failures must not wedge this
    // clientMessageId in "processing" until TTL expiry.
    if (turnClaimKey) {
      await releaseChatTurnClaim(turnClaimKey);
      turnClaimKey = null;
    }
    if (error instanceof AiConsentWithdrawnError) {
      return NextResponse.json(
        {
          error: "AI chat is turned off in your privacy settings",
          reply:
            "AI chat is turned off in your privacy settings. You can turn it back on in Settings.",
          code: error.code,
        },
        { status: 403 },
      );
    }
    if (error instanceof AiProviderKilledError) {
      return NextResponse.json(
        {
          error: "AI chat is temporarily unavailable",
          reply: "AI chat is temporarily unavailable. Please try again later.",
          code: error.code,
        },
        { status: 503 },
      );
    }
    if (error instanceof AiBudgetExceededError) {
      return NextResponse.json(
        {
          error: "Monthly AI limit reached",
          reply: "You have reached this month's AI limit. Your saved reports remain available.",
          code: error.code,
        },
        { status: 429 },
      );
    }
    logger.error({ err: error }, "Chat API error:");
    return NextResponse.json(
      { error: "Chat failed", reply: "I'm having trouble responding right now. Please try again." },
      { status: 500 },
    );
  }
}
