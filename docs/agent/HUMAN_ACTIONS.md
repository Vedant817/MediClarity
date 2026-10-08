# Human Actions Queue (only Vedant can do these)

_Escalate ONLY for: real money, legal/compliance sign-off, real credentials or secrets, production deploys that process real PHI, and external communications. When an item is completed, tick it (Status → DONE); the agent checks this file on every resume._

| ID | Created | Category (money/legal/credentials/prod-PHI/external-comms) | Action | Exact steps | Expected output → where to put it | Unblocks | Est. cost | Status |
|---|---|---|---|---|---|---|---|---|
| HA-001 | 2026-10-07 | credentials | Enable branch protection on `main` requiring CI checks | GitHub → repo Settings → Branches → Branch protection rules → Add rule for `main`: require status checks `lint`, `typecheck`, `test`, `build`, `audit`, `secrets`; require PRs; require branches up to date; do not allow force-push or deletions | None (repo setting). Confirm to the agent so T0.4 can be marked DONE | T0.4 exit | ₹0 | OPEN |
| HA-002 | 2026-10-07 | credentials | Verify git push access for phase branches and tags | Run `git push -u origin phase/p0-bootstrap` (or confirm an auth helper is configured). Do NOT configure credentials yourself — if push fails, tell the agent | Working push access, or a note that work stays local | Phase-branch push after each merge (§3.4) | ₹0 | OPEN |

_No other escalations yet. Every feature that needs real money, live credentials, production PHI, legal sign-off, or external communication will queue here with exact steps and keep the agent working on unblocked tasks._
