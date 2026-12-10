// P6 T6.4: the email transport.
//
// One narrow interface, implemented by the Resend REST API (fetch, no SDK) and
// by an injected capture transport in tests. Without RESEND_API_KEY and
// EMAIL_FROM there is no transport at all: the sweep then sends nothing rather
// than pretending. See ADR-0012 for why this is not react-email/nodemailer.

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
};

export type EmailTransport = {
  send(message: EmailMessage): Promise<void>;
};

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/** Resend's REST API; one JSON POST per message. */
export function resendTransport(options: {
  apiKey: string;
  from: string;
  fetchImpl?: typeof fetch;
}): EmailTransport {
  const doFetch = options.fetchImpl ?? fetch;
  return {
    async send(message) {
      const response = await doFetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: message.headers,
        }),
      });
      if (!response.ok) {
        throw new Error(`Email provider rejected the message (${response.status})`);
      }
    },
  };
}
