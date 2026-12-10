// P6 T6.4: the retest reminder email.
//
// PHI minimization is structural: this function receives only URLs, so no
// analyte name, value, range or condition label can reach the email even by
// accident. The email says a retest is due and links back to the app.

export type RetestEmail = { subject: string; text: string; html: string };

export type RetestEmailLinks = {
  /** Absolute app URL, no trailing slash. */
  appUrl: string;
  /** Signed one-click unsubscribe URL. */
  unsubscribeUrl: string;
};

export function retestEmail({ appUrl, unsubscribeUrl }: RetestEmailLinks): RetestEmail {
  const trendsUrl = `${appUrl}/dashboard/trends`;
  const settingsUrl = `${appUrl}/dashboard/reminders`;
  const subject = "It's time for the retest you scheduled";
  const text = [
    "Hello,",
    "",
    "This is the retest reminder you set in MediClarity.",
    "Open your trends to see your last results and what changed:",
    trendsUrl,
    "",
    "You set this interval yourself; your doctor can advise how often to retest.",
    `Change or turn off this reminder: ${settingsUrl}`,
    `Unsubscribe from reminder emails: ${unsubscribeUrl}`,
    "",
    "MediClarity is information only and not medical advice.",
  ].join("\n");
  const html = [
    "<p>Hello,</p>",
    "<p>This is the retest reminder you set in MediClarity.</p>",
    `<p><a href="${trendsUrl}">Open your trends</a> to see your last results and what changed.</p>`,
    "<p>You set this interval yourself; your doctor can advise how often to retest.</p>",
    `<p>Change or turn off this reminder in <a href="${settingsUrl}">your reminders</a>, or <a href="${unsubscribeUrl}">unsubscribe from reminder emails</a>.</p>`,
    '<p style="color:#475569">MediClarity is information only and not medical advice.</p>',
  ].join("\n");
  return { subject, text, html };
}
