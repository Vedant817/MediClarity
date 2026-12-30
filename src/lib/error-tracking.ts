// P5 T5.5 — error tracking that cannot carry PHI off the machine.
//
// The SDK is Sentry-protocol compatible (Sentry SaaS or self-hosted GlitchTip),
// initialized only when SENTRY_DSN is set. Two guarantees do the real work:
//   - sendDefaultPii is false and session replay is sampled at 0;
//   - every event and breadcrumb passes through the T5.1 redactor before it is
//     sent, and the user object is dropped entirely.
//
// The scrubbing functions are pure and tested without the SDK or a network.
import type { Breadcrumb, Event } from "@sentry/nextjs";

import { serverEnv } from "./env.ts";
import { redact, scrubPii } from "./redact.ts";

const MAX_MESSAGE = 2000;

function safeText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return scrubPii(value).slice(0, MAX_MESSAGE);
}

/** Filesystem paths: keep the shape, drop id-like segments, scrub the rest. */
function safePath(value: string | undefined): string | undefined {
  if (!value) return value;
  return value.replace(/\/([^/\s]+)/g, (segment, part: string) => {
    const scrubbed = scrubPii(part);
    if (scrubbed !== part) return `/${scrubbed}`;
    return /\d/.test(part) || part.length > 24 ? "/:id" : segment;
  });
}

/** Code identifiers only; an id-shaped or opaque token is refused. */
function safeIdentifier(value: string | undefined): string | undefined {
  if (!value) return value;
  const scrubbed = scrubPii(value);
  if (!/^[A-Za-z_$][\w$.:<>\[\] -]{0,80}$/.test(scrubbed)) return "[REDACTED]";
  if (
    /^(?:user|report|share|session|patient|org|lab|conversation|msg|doc|file|key|api)_/i.test(
      scrubbed,
    )
  ) {
    return "[REDACTED]";
  }
  if (/[0-9a-f]{8,}/i.test(scrubbed)) return "[REDACTED]";
  return scrubbed;
}

/** Scrub one breadcrumb; returns a new object. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb {
  return {
    ...breadcrumb,
    message: breadcrumb.message ? safeText(breadcrumb.message) : breadcrumb.message,
    data: breadcrumb.data ? (redact(breadcrumb.data) as Breadcrumb["data"]) : breadcrumb.data,
  };
}

/**
 * The `beforeSend` hook. Returns a new event with:
 *   - the user object removed (no id, email or IP leaves);
 *   - the request reduced to method + path (no query, headers or body);
 *   - message, exception values, stack context lines and breadcrumbs scrubbed;
 *   - extra/contexts/tags deep-redacted by key.
 */
export function scrubErrorEvent<T extends Event>(event: T): T {
  const out: Event = { ...event };

  delete out.user;

  if (out.request) {
    // The path itself is not safe: share tokens and report ids live in URLs.
    // The route pattern is available as `transaction`, so only the method stays.
    out.request = { method: out.request.method };
  }
  // `transaction` and `request.url` can embed a raw path (share token, report
  // id); both are dropped rather than regex-scrubbed.
  delete out.transaction;
  if (out.logentry) {
    // Rebuilt, not spread: an unknown field on the log entry is exactly how a
    // second message copy would survive the scrub. Params are interpolation
    // values, so strings are redacted wholesale.
    out.logentry = {
      message: out.logentry.message ? safeText(out.logentry.message) : out.logentry.message,
      params: out.logentry.params
        ? (out.logentry.params.map((param) =>
            typeof param === "string" ? `[REDACTED:${param.length}]` : redact(param),
          ) as typeof out.logentry.params)
        : out.logentry.params,
    };
  }
  // Fingerprints are derived from message text and can carry it.
  delete out.fingerprint;

  if (out.message) out.message = safeText(out.message);
  if (out.extra) out.extra = redact(out.extra);
  if (out.contexts) out.contexts = redact(out.contexts) as Event["contexts"];
  if (out.tags) out.tags = redact(out.tags) as Event["tags"];
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.map((b) => scrubBreadcrumb(b));

  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((value) => ({
        ...value,
        type: safeText(value.type),
        value: safeText(value.value),
        mechanism: value.mechanism
          ? {
              ...value.mechanism,
              type: safeIdentifier(value.mechanism.type) as typeof value.mechanism.type,
              data: value.mechanism.data
                ? (redact(value.mechanism.data) as typeof value.mechanism.data)
                : value.mechanism.data,
            }
          : value.mechanism,
        stacktrace: value.stacktrace
          ? {
              ...value.stacktrace,
              frames: value.stacktrace.frames?.map((frame) => ({
                ...frame,
                filename: safePath(frame.filename),
                abs_path: safePath(frame.abs_path),
                function: safeIdentifier(frame.function),
                context_line: frame.context_line
                  ? scrubPii(frame.context_line)
                  : frame.context_line,
                pre_context: frame.pre_context?.map((line) => scrubPii(line)),
                post_context: frame.post_context?.map((line) => scrubPii(line)),
                vars: frame.vars ? (redact(frame.vars) as typeof frame.vars) : frame.vars,
              })),
            }
          : value.stacktrace,
      })),
    };
  }

  return out as T;
}

function configuredDsn(): string | undefined {
  try {
    return serverEnv.SENTRY_DSN;
  } catch {
    return undefined;
  }
}

/**
 * Start error tracking when a DSN exists. `tracesSampleRate` stays 0 because
 * OTel (T5.3) owns tracing; replay is disabled everywhere.
 */
export async function initErrorTracking(): Promise<{ started: boolean; reason?: string }> {
  const dsn = configuredDsn();
  if (!dsn) return { started: false, reason: "SENTRY_DSN is not set" };
  const Sentry = await import("@sentry/nextjs");
  Sentry.init({
    dsn,
    // Sentry v11's data-collection switches: nothing about the person, the
    // request or the model content is collected. beforeSend is the second line.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
    },
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: (event) => scrubErrorEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  });
  return { started: true };
}

type NextRequestInfo = {
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
};
type NextRequestContext = {
  routerKind: string;
  routePath: string;
  routeType: string;
};

/**
 * Next's `onRequestError` hook: forward a server error to Sentry when (and only
 * when) tracking was configured. The event still passes through beforeSend.
 */
export async function captureServerRequestError(
  error: unknown,
  request: NextRequestInfo,
  context: NextRequestContext,
): Promise<void> {
  if (!configuredDsn()) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.captureRequestError(
    error as Error,
    request as unknown as Parameters<typeof Sentry.captureRequestError>[1],
    context as unknown as Parameters<typeof Sentry.captureRequestError>[2],
  );
}
