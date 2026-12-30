/**
 * Pure retry decisions for resumable chunk uploads (extracted from the
 * upload client loop so the policy is property-testable):
 *  - only transient statuses retry (401 token refresh, 408, 5xx gateways),
 *  - never retry past the final attempt,
 *  - deterministic client errors surface immediately; network-style
 *    failures (status 0 / non-ApiError) retry within budget.
 */

export const CHUNK_RETRY_STATUSES: readonly number[] = [401, 408, 500, 502, 503, 504];

export const CHUNK_MAX_ATTEMPTS = 2;

export function isRetryableChunkStatus(status: number): boolean {
  return CHUNK_RETRY_STATUSES.includes(status);
}

export function shouldRetryChunkStatus(
  status: number,
  attempt: number,
  maxAttempts: number = CHUNK_MAX_ATTEMPTS,
): boolean {
  return isRetryableChunkStatus(status) && attempt < maxAttempts - 1;
}

/**
 * Whether a caught chunk-upload error must surface now. `status` is the
 * ApiError status, or null for non-ApiError failures (network throws).
 * Deterministic statuses (non-0, non-401) always surface; anything else
 * surfaces only once the attempt budget is exhausted.
 */
export function chunkErrorRethrows(
  status: number | null,
  attempt: number,
  maxAttempts: number = CHUNK_MAX_ATTEMPTS,
): boolean {
  if (status !== null && status !== 0 && status !== 401) return true;
  return attempt >= maxAttempts - 1;
}
