# Local evaluation workflow

This directory holds this guide only. Keep all inputs and outputs on an encrypted volume outside the checkout, with cloud sync, clipboard sync, browser extensions and remote logging disabled. Never put patient data in git, logs, tickets, file names, screenshots or shared browsers. Use an opaque case ID. Keep the consent register separate. The draft in [eval-consent-draft.md](../../docs/compliance/eval-consent-draft.md) requires legal review. HA-017 blocks real use.

1. Run OCR locally on one upright PNG or JPEG at a time. Use the exact same raster for OCR and review. Inputs are limited to 16 MiB, 24 million pixels and 1,500 regions. Do not use a vendor OCR endpoint.
2. Build the JSON below with pixel coordinates from the top left. Mark names, addresses, phone numbers, IDs, clinician details, barcodes, QR codes and uncertain areas private. Leave reviewed false until a human checks the exact pixels. Approve only tight measurement boxes free of other marks. Unlisted pixels stay black. Overlap suppresses the whole row. Unknown names, complex layouts and unsupported units are excluded. Record exclusions to track bias.
3. For age use kind `age` and integer years. For DOB use kind `dob` and ISO dates for both text and reportDate. Only a decade band or 80+ may survive. Age pixels stay hidden.
4. In a dedicated PowerShell session from the repo root set `$env:NODE_ENV = "development"` and run `node --experimental-strip-types eval/label-ui/review.mjs E:/case/page.png E:/case/regions.json E:/case/out` using an existing empty output folder. The tool creates review.html exclusively. Keep this file private.
5. Open locally in an isolated offline browser. Check all pixels before labeling. If any identifiers remain, reject the artifact and redo the boxes. Exclude mismatches or correct transcription. Use only printed ranges and flags. Copy the reviewed JSON to the encrypted workspace. Have a second reviewer check it and record disagreements separately. It is a label fragment, not a published eval record. Follow the approved deletion schedule for every copy.

```json
{
  "sourceSha256": "replace with lowercase SHA-256 of original page at OCR time",
  "width": 500,
  "height": 260,
  "reportDate": "2026-01-01",
  "regions": [
    { "kind": "private", "x": 0, "y": 0, "width": 500, "height": 60 },
    {
      "kind": "measurement",
      "reviewed": true,
      "text": "Glucose 87 mg/dL",
      "x": 15,
      "y": 80,
      "width": 255,
      "height": 43
    }
  ]
}
```

Run `node --experimental-strip-types eval/label-ui/check.mjs` for a synthetic Chrome check. The masked output cannot establish anonymity or full-page OCR accuracy.
