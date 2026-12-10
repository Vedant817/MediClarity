// P5 T5.2 — structured logging.
//
// One JSON logger for the whole server. Every argument passes through the T5.1
// redactor before pino serializes it, so a log line cannot carry PHI even when a
// caller logs a whole request body or an Error. Request-scoped loggers carry the
// `x-request-id` header (or a generated id) so web and worker events correlate.
import { randomUUID } from "node:crypto";

import pino from "pino";

import { serverEnv } from "./env.ts";
import { redact, scrubPii } from "./redact.ts";

export type Logger = pino.Logger;

function safeEnv<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    // An invalid ambient environment must not make logging throw.
    return fallback;
  }
}

const LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal", "silent"]);

export function logLevel(): string {
  const configured = safeEnv(() => serverEnv.LOG_LEVEL, undefined);
  if (configured && LEVELS.has(configured)) return configured;
  return safeEnv(() => serverEnv.NODE_ENV, "development") === "production" ? "info" : "debug";
}

function serialize(arg: unknown): unknown {
  if (arg instanceof Error) {
    // Errors have no enumerable fields, so serialize them the way pino does
    // first, then redact the message/stack text. Wrapped under `err` to keep
    // the conventional log shape.
    return redact({ err: pino.stdSerializers.err(arg) });
  }
  if (typeof arg === "string") return scrubPii(arg);
  if (arg && typeof arg === "object") return redact(arg);
  return arg;
}

/**
 * Build a logger. The destination is injectable so tests can capture output
 * without touching stdout.
 */
export function createLogger(destination?: pino.DestinationStream): Logger {
  return pino(
    {
      level: logLevel(),
      base: {
        service: "mediclarity",
        env: safeEnv(() => serverEnv.NODE_ENV, "development"),
      },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      hooks: {
        logMethod(args, method) {
          const safe = args.map(serialize);
          (method as (...a: unknown[]) => void).apply(this, safe);
        },
      },
    },
    destination,
  );
}

/**
 * Wrap a logger so the ordinary `.child()` idiom also redacts its bindings.
 * pino's logMethod hook never sees child bindings, so the wrapper is the only
 * place that can enforce it for every caller.
 */
export function withRedactingChildren(parent: Logger): Logger {
  return new Proxy(parent, {
    get(target, property) {
      if (property === "child") {
        return (bindings?: Record<string, unknown>, options?: unknown) =>
          withRedactingChildren(
            target.child(redact(bindings ?? {}) as Record<string, unknown>, options as never),
          );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export const logger: Logger = withRedactingChildren(createLogger());

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

type HeaderSource = { headers: { get(name: string): string | null } };

/**
 * The request's correlation id: the inbound `x-request-id` when it is a sane
 * token, otherwise a fresh UUID. An arbitrary client value is never echoed.
 */
export function requestIdFor(request: HeaderSource): string {
  const incoming = request.headers.get("x-request-id");
  if (incoming && REQUEST_ID.test(incoming)) return incoming;
  return randomUUID();
}

/** A logger bound to one request, plus the id to put on the response. */
export function requestLogger(
  request: HeaderSource,
  bindings: Record<string, unknown> = {},
): { requestId: string; log: Logger } {
  const requestId = requestIdFor(request);
  // `logger` is the redacting-child wrapper, so the bindings are filtered.
  return { requestId, log: logger.child({ requestId, ...bindings }) };
}

/**
 * A child logger whose bindings are redacted first: pino's logMethod hook sees
 * call arguments only, never child bindings.
 */
export function childLogger(parent: Logger, bindings: Record<string, unknown>): Logger {
  return parent.child(redact(bindings) as Record<string, unknown>);
}
