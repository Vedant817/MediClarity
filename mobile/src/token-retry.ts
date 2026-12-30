/**
 * Bounded token acquisition for the Clerk session-restore window
 * (F-SU-61): after launch/JS reload, getToken() can transiently return
 * null (or throw) while the persisted session restores asynchronously.
 * Retry a bounded number of times with a short delay; provider errors
 * count as a miss, never propagate. Pure — the caller maps an exhausted
 * null to its own auth error.
 */
export type TokenFetcher = () => Promise<string | null>;

export async function resolveAuthToken(
  fetchToken: TokenFetcher,
  opts: {
    attempts: number;
    delayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<string | null> {
  const attempts = Math.max(1, Math.floor(opts.attempts));
  const delayMs = opts.delayMs ?? 250;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; attempt < attempts; attempt++) {
    let token: string | null;
    try {
      token = await fetchToken();
    } catch {
      token = null;
    }
    if (token) return token;
    if (attempt < attempts - 1) {
      await sleep(delayMs);
    }
  }
  return null;
}
