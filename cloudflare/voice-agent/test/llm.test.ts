import { describe, expect, it, vi } from "vitest";
import { generateVoiceAnswer, pruneHistory, repairSpokenTranscript } from "../src/workers-ai-llm";

describe("Workers AI voice generation", () => {
  it("returns the direct non-streaming response exactly once", async () => {
    const run = vi.fn(async (_model: string, _input: Record<string, unknown>) => ({
      response: "Your health record is currently empty.",
    }));
    const answer = await generateVoiceAnswer(
      { run } as unknown as Ai,
      "Use the supplied record only.",
      [{ role: "assistant", content: "How can I help?" }],
      "What is in my record?",
      new AbortController().signal,
    );

    expect(answer).toBe("Your health record is currently empty.");
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0]?.[1]).toMatchObject({
      max_tokens: 700,
      temperature: 0.2,
      messages: [
        { role: "system", content: "Use the supplied record only." },
        { role: "assistant", content: "How can I help?" },
        { role: "user", content: "What is in my record?" },
      ],
    });
  });

  it("retries once on transient 503/429 errors and succeeds without losing the turn", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("overloaded"), { status: 503 }))
      .mockResolvedValueOnce({ response: "Your latest HbA1c is 6.2 percent." });
    const answer = await generateVoiceAnswer(
      { run } as unknown as Ai,
      "System prompt",
      [],
      "What is my HbA1c?",
      new AbortController().signal,
    );
    expect(answer).toBe("Your latest HbA1c is 6.2 percent.");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable 400 errors", async () => {
    const run = vi.fn().mockRejectedValueOnce(Object.assign(new Error("bad req"), { status: 400 }));
    await expect(
      generateVoiceAnswer(
        { run } as unknown as Ai,
        "System prompt",
        [],
        "What is my HbA1c?",
        new AbortController().signal,
      ),
    ).rejects.toThrow("bad req");
    expect(run).toHaveBeenCalledOnce();
  });

  it("prunes long conversation history within message and character budgets", () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `msg-${i} ` + "x".repeat(600),
    }));
    const pruned = pruneHistory(history, 16, 2_000);
    expect(pruned.length).toBeLessThanOrEqual(4);
    expect(pruned[pruned.length - 1]?.content).toContain("msg-29");
  });

  it("repairs a garbled reports-and-precautions transcript without calling the model", async () => {
    const run = vi.fn();
    const cleaned = await repairSpokenTranscript(
      { run } as unknown as Ai,
      "Three to five or four motrophs. last three or four reports. tell me the precautions I should take?",
      ["HbA1c", "Metformin XR"],
      new AbortController().signal,
    );
    expect(cleaned).toBe("Based on my last three or four reports, what precautions should I take?");
    expect(run).not.toHaveBeenCalled();
  });

  it("skips the LLM repair call on clear medical questions after deterministic normalization", async () => {
    const run = vi.fn();
    const cleaned = await repairSpokenTranscript(
      { run } as unknown as Ai,
      "what was my latest hemo a one c",
      ["HbA1c"],
      new AbortController().signal,
    );
    expect(cleaned).toBe("what was my latest HbA1c");
    expect(run).not.toHaveBeenCalled();
  });

  it("uses a confident model repair only when deterministic gates detect garbled speech", async () => {
    const run = vi.fn(async () => ({
      response: '{"cleaned":"What was my latest HbA1c?","confident":true}',
    }));
    const cleaned = await repairSpokenTranscript(
      { run } as unknown as Ai,
      "blah fizz buzz quark something garbled",
      ["HbA1c"],
      new AbortController().signal,
    );
    expect(cleaned).toBe("What was my latest HbA1c?");
    expect(run).toHaveBeenCalledOnce();
  });
});
