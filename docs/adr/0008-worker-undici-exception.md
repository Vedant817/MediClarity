# 8. Accepted exception: worker's transitive `undici` advisory (documented, mitigated)

- Status: Accepted
- Date: 2026-10-13
- Phase/Task: T0.7 (finding F-CI-08 follow-up)

## Context

The voice Worker (`cloudflare/voice-agent`) had a much worse production audit than the web app: 7 high and 1 critical. Most of that came from `agents@0.22.0` pulling the vulnerable `@modelcontextprotocol/client` and `@modelcontextprotocol/sdk` ranges, plus `undici@7.x`.

Upgrading to `agents@0.28.0` + `@cloudflare/voice@0.5.0` (exact pins, verified against all 30 worker tests and `voice:typecheck`) cleared the MCP advisories entirely: 7 high + 1 critical → **1 high**. Both are exact pins per ADR-0004, so the upgrade cannot drift.

The remaining finding is `undici@7.0.0–7.29.0`, three advisories:

- `GHSA-rfgv-xxqx-mfg5` — DoS via unrequested WebSocket subprotocol
- `GHSA-2gqq-gqf2-x968` — response truncation via oversized chunked responses
- `GHSA-w293-vg96-wgc3` — TLS certificate validation bypass via dropped `connect` options on `BalancedPool`

`npm audit fix` does not resolve it: `undici` 8.x is a breaking major, and the vulnerable copy arrives through `@ai-sdk/provider-utils@5.0.59` (`^7.29.0`) inside `agents@0.28.0`.

## Decision

**Accept the single remaining high with a documented rationale, and do not force-upgrade.**

`undici` reaches the Worker only through `@ai-sdk/provider-utils`, part of the AI SDK integration inside `agents`. The Worker's actual outbound traffic is the Workers AI binding (`workers-ai-llm.ts`, `workers-ai-stt.ts`), which is a platform binding, not `undici`. The three advisories need attacker-controlled HTTP: an unrequested WebSocket subprotocol, a hostile chunked response, or a proxy stripping `connect` options.

Mitigations that already hold:

- The Worker validates every inbound request with an HMAC capability check (`src/auth.ts`, `voice-auth.ts`) before any AI call, so an unauthenticated attacker cannot drive it into an outbound request.
- Outbound destinations are the Workers AI endpoints, not attacker-chosen URLs; the SSRF surface here is nil.
- T3.1 moves the gateway/self-hosted inference path in front of this, and T10.2 replaces Workers AI entirely, which removes `agents` and with it `undici`.

## Alternatives considered

1. **`npm audit fix --force` to undici 8.x** — why not: it breaks the `@ai-sdk/provider-utils` peer range inside `agents`, which is the voice runtime we just validated. Trading a documented, unreachable advisory for a broken voice channel is the wrong trade.
2. **Pin `undici` to a patched 7.x if one ships** — why not: none exists; 7.29.0 is the highest 7.x and the advisory range ends at it. Revisit when `agents` moves to a version depending on `undici` 8.
3. **Drop `agents` now** — why not: the voice channel works and is tested (30 tests). Replacing it belongs to P3/T10.2, where the self-hosted voice stack lands.

## Trade-offs

- Gain: the worker audit drops from 7 high + 1 critical to 1 high, with the residual advisory documented, scoped, and given an expiry condition.
- Cost: `npm --prefix cloudflare/voice-agent audit --omit=dev --audit-level=high` still exits 1. That must be stated plainly in the ledger, not hidden.

## Drawbacks / risks

- The advisory is real, not theoretical. If the Worker is ever changed to fetch attacker-influenced URLs through `@ai-sdk`, this decision no longer holds and must be revisited immediately.
- The root `npm audit` gate stays green, so nothing in CI enforces this exception. The worker audit is not wired into CI yet (follow-up below).

## Reversibility (cost to undo)

Trivial: the two exact pins in `cloudflare/voice-agent/package.json` can be set back, though that restores 7 high + 1 critical. The accepted-exception record lives in ADR-0008 and FINDINGS.

## Follow-ups (tasks/findings created)

- Re-check when `agents` publishes a version depending on `undici` 8.x; delete this ADR then.
- T10.2 (self-hosted voice) removes `agents` from the runtime and closes the finding permanently.
- Wire the worker audit into CI as a non-blocking job that reports, so drift is visible before it becomes a surprise.
- T0.4 CI should add a `deps` job running the root `npm run deps:check`.
