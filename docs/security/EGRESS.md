# Outbound egress and SSRF policy

_Last updated: 2026-12-10 (P6 T2.10). Code: `src/lib/safe-fetch.ts`,
`src/lib/safe-url.ts`._

## Rules for server-initiated requests

- **Never fetch a user-supplied URL with plain `fetch`.** Use
  `safeFetchDocument`, which:
  - allows HTTPS only, with no credentials in the URL;
  - resolves the host once, refuses unless **every** answer is public
    (blocking loopback, RFC1918, link-local, metadata, CGNAT, multicast,
    documentation ranges, IPv6-mapped IPv4, and the decimal/octal/hex IPv4
    spellings the URL parser normalizes);
  - **pins the socket to one validated address** through a custom `lookup`, so
    a second DNS answer cannot redirect the connection;
  - follows at most 3 redirects, re-validating each hop;
  - enforces a 20 MB body cap and a 15 s timeout, and accepts only PDF, JPEG,
    PNG or WebP;
  - returns bytes; callers additionally check magic bytes with
    `upload-security`.
- **Vendors never fetch user URLs.** OCR receives bytes through the vendor's
  own file store and signed URL (see `runOcrFromBytes`), not the user's link.
- Uploads to our own object storage and calls to fixed provider endpoints
  (Stripe, Razorpay, Resend, Clerk, Mongo) are the only other outbound traffic.

## Production egress allowlist

The deployment should run behind an egress proxy that permits only:
`api.stripe.com`, `api.razorpay.com`, `lumberjack.razorpay.com`,
`api.resend.com`, Clerk's API host, the MongoDB connection host, the
Mistral OCR host, and the object-storage host. Recommended implementation:
Stripe's open-source **smokescreen** proxy (or the platform's egress
firewall). Configuring it in production needs deployment access, tracked as a
human action alongside the deployment work.

## What this does not solve

- DNS rebinding inside a _vendor's_ infrastructure is out of our control; we
  remove it by never sending the vendor a user URL.
- A public host that later serves malicious content is a content problem;
  magic-byte and size checks bound it, and OCR output is treated as data.
