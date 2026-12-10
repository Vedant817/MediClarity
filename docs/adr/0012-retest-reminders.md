# ADR-0012: Retest reminders use a cron sweep and one plain email template

- Status: accepted
- Date: 2026-12-10
- Task: P6 T6.4 (chronic retest reminders)

## Context

T6.4 asks for a retention loop: the user picks a retest interval, a scheduler
notices when it is due, and an email brings them back. The playbook allows
"BullMQ repeatable jobs or a daily cron sweep" and "Resend (or self-host SMTP
via Postal/Mailpit in dev; ADR), using templates in react-email".

This deployment has no Redis/Valkey yet (the target architecture adds it), no
email account, and no verified sending domain. The product also holds PHI, so
the email itself must be boring: no values, no analyte names, no condition
labels.

## Decision

1. **Scheduler: a daily cron sweep, not a queue.** The sweep is a pure server
   function (`src/lib/retest-sweep.ts`) exposed as
   `POST /api/reminders/sweep`, authorized by `x-reminder-secret`. Any cron
   host (system cron, a Render cron job, a GitHub scheduled workflow) can call
   it with `curl`; nothing needs a worker process. BullMQ can replace the
   trigger later without changing the sweep logic.
2. **Idempotency lives in the database, not in the scheduler.** A reminder
   records `lastSentFor` (the due day already notified) and a short-lived
   `pendingSend` lease. Two concurrent sweeps cannot double-send, and a crashed
   send is retried after the lease expires.
3. **One plain template instead of react-email.** The template is a pure
   function (`src/lib/retest-email.ts`) that receives only URLs, so it cannot
   leak PHI even by mistake, and it is tested by snapshot-style assertions.
   Adding react-email (and its build step) for a single email would be more
   surface than value; a future multi-template need can migrate without
   changing the transport.
4. **Transport: Resend's REST API over `fetch`, no SDK.** The `EmailTransport`
   interface has one method, so tests inject a capture double and the dev
   environment can run without any provider. Without `RESEND_API_KEY` and
   `EMAIL_FROM` there is no transport and the sweep sends nothing; it never
   pretends.
5. **Fail closed on unsubscribe.** `REMINDER_SECRET` signs stateless
   unsubscribe tokens; without it the sweep refuses to send, because an email
   that cannot be unsubscribed must not leave the building.
6. **Quiet hours in IST.** Sends happen only between 09:00 and 21:00 IST.

## Consequences

- The loop works with zero infrastructure beyond the existing app and cron.
- Delivery is only real once a sending domain and Resend key exist
  (HA-009); until then reminders are stored and the UI says email is not
  enabled on this deployment.
- No delivery analytics or bounce handling yet; Resend's dashboard covers
  that until a webhook is needed.
