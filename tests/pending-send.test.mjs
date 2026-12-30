import test from "node:test";
import assert from "node:assert/strict";
import { locatePendingServerTurn } from "../src/lib/pending-send.ts";

// Reconnect resync decision for a locally-sent Record Chat turn whose first
// delivery attempt failed at network level. locatePendingServerTurn decides
// adopt-server-pair (hasAssistantReply) vs resend-exactly-once (userIndex -1
// or a lone trailing user turn to reuse).

const CLIENT_ID = "11111111-2222-3333-4444-555555555555";
const OTHER_CLIENT_ID = "99999999-8888-7777-6666-555555555555";

test("adopts by clientMessageId when the persisted pair carries our turn id", () => {
  const server = [
    { role: "user", content: "What is my HbA1c?", clientId: CLIENT_ID },
    { role: "assistant", content: "Your HbA1c is ..." },
  ];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 0 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: true,
    userIndex: 0,
  });
});

test("lone persisted user turn (reply lost) is reused, not adopted", () => {
  const server = [{ role: "user", content: "What is my HbA1c?", clientId: CLIENT_ID }];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 0 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: false,
    userIndex: 0,
  });
});

test("send while offline from the start, unique text: nothing landed, resend", () => {
  // The fetch never reached the server; the server tail is an older,
  // different question. Resync must not adopt and must resend once.
  const server = [
    { role: "user", content: "What medications am I on?" },
    { role: "assistant", content: "None recorded." },
  ];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 2 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: false,
    userIndex: -1,
  });
});

test("send while offline from the start, repeated question: earlier identical pair must not adopt", () => {
  // Regression (Wave drop-test S1): the user re-asks an identical question
  // while offline, so the first fetch never reaches the server. The tail
  // server pair is the EARLIER identical question's reply. Adopting it
  // clears the pending send with no delivery: bubble vanishes, no resend.
  const server = [
    { role: "user", content: "What is my HbA1c?" },
    { role: "assistant", content: "Earlier answer." },
  ];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 2 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: false,
    userIndex: -1,
  });
});

test("tail turn carrying a different clientMessageId is provably not ours", () => {
  const server = [
    { role: "user", content: "What is my HbA1c?", clientId: OTHER_CLIENT_ID },
    { role: "assistant", content: "Earlier answer." },
  ];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 2 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: false,
    userIndex: -1,
  });
});

test("genuinely landed pair at the pending index still adopts without client ids", () => {
  // First attempt reached the server and persisted the pair, but the reply
  // was lost in the drop. The synced tail pair sits exactly at the pending
  // bubble's append index: adopt it, do not resend (exactly-once).
  const server = [
    { role: "user", content: "What medications am I on?" },
    { role: "assistant", content: "None recorded." },
    { role: "user", content: "What is my HbA1c?" },
    { role: "assistant", content: "Your HbA1c is ..." },
  ];
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 2 };
  assert.deepEqual(locatePendingServerTurn(server, pending), {
    hasAssistantReply: true,
    userIndex: 2,
  });
});

test("empty server history: resend", () => {
  const pending = { text: "What is my HbA1c?", clientId: CLIENT_ID, index: 0 };
  assert.deepEqual(locatePendingServerTurn([], pending), {
    hasAssistantReply: false,
    userIndex: -1,
  });
});
