// P6: flag numeric-looking tokens that contain visually similar letters.
//
// Idea source: "Improving OCR Accuracy Through Multi-Classifier Verification
// of Visually Similar Characters" (arXiv:2610.22726). A cheap deterministic
// version: a token that mixes digits with characters that can be a misread
// digit (O/0, l/1, S/5, ...) is suspect and gets a suggested reading. It is an
// advisory signal, not a correction: it cannot see a dropped separator or a
// lost decimal point.

const CONFUSABLE: Record<string, string> = {
  O: "0",
  o: "0",
  D: "0",
  I: "1",
  l: "1",
  S: "5",
  s: "5",
  B: "8",
  Z: "2",
  G: "6",
  q: "9",
  g: "9",
};

export type SuspectToken = { token: string; suggestion: string };

const TOKEN = /[A-Za-z0-9][A-Za-z0-9.^%/]*/g;

/** Tokens that mix at least one digit with at least one confusable letter. */
export function suspectNumericTokens(text: string): SuspectToken[] {
  const suspects: SuspectToken[] = [];
  for (const token of String(text ?? "").match(TOKEN) ?? []) {
    if (!/\d/.test(token)) continue;
    let suggestion = "";
    let confusables = 0;
    for (const character of token) {
      const replacement = CONFUSABLE[character];
      if (replacement) {
        confusables += 1;
        suggestion += replacement;
      } else {
        suggestion += character;
      }
    }
    if (confusables > 0) suspects.push({ token, suggestion });
  }
  return suspects;
}
