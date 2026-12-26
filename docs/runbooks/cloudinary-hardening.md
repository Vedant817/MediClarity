# Cloudinary Short-Term Hardening Runbook (T2.7)

## Overview

Before MediClarity completes full cutover to self-hosted S3-compatible object storage (T2.8), report files uploaded to Cloudinary must never be publicly accessible via unauthenticated `res.cloudinary.com/.../upload/...` URLs or carry patient-identifying filenames.

T2.7 hardens `src/lib/cloudinary.ts` and `src/lib/storage.ts`:

1. **Server-enforced private uploads (`src/lib/cloudinary.ts`)**:
   - `uploader.upload` strips caller-supplied `type`, `use_filename`, `unique_filename`, and `filename_override` and forces:
     - `type: "authenticated"`
     - `use_filename: false`
     - `unique_filename: true`
   - `uploader.destroy` defaults to `type: "authenticated"` (with an explicit override option for cleaning up legacy `upload` assets).
2. **Short-lived signed read URLs (`signedReadUrl`)**:
   - `signedReadUrl(publicId, options?)` generates a signed download/delivery URL with TTL strictly clamped to `<= 300` seconds (5 minutes) via `cloudinarySdk.utils.private_download_url` (or `cloudinarySdk.url(..., { type: "authenticated", sign_url: true, secure: true, expires_at })` fallback).
   - Refuses to return any unsigned or public Cloudinary delivery URL.
3. **Storage layer wiring (`src/lib/storage.ts`)**:
   - `cloudinaryProvider.signedReadUrl(publicId, options?)` returns a short-lived signed URL (`<= 300` s) in live Cloudinary mode, and safely returns `""` in fixtures mode (`ALLOW_DEVELOPMENT_FIXTURES=true`) or on error.
   - `s3Provider` keeps `STORAGE_PROVIDER=s3` working and lowers `SIGNED_URL_SECONDS` from `3600` to `300` (`<= 5` minutes) for both upload and read presigns.
4. **URL redaction & detection helpers**:
   - `isPublicCloudinaryUrl(url)` identifies legacy `res.cloudinary.com/.../upload/...` URLs.
   - `redactPersistedUrl(result)` clears `secure_url` so callers persist `public_id` / `storageId` only.

## Migrating Legacy Public Cloudinary Assets

The migration script `scripts/migrations/20261226-cloudinary-authenticated.ts` converts legacy `Report` documents with public Cloudinary `fileUrl` values to `authenticated` delivery and clears `fileUrl` in favor of `storageId`.

### 1. Dry Run (default — zero mutations)

Local database:

```bash
node --experimental-strip-types scripts/migrations/20261226-cloudinary-authenticated.ts
```

Non-local / production database (after taking a MongoDB backup):

```bash
node --experimental-strip-types scripts/migrations/20261226-cloudinary-authenticated.ts --allow-non-local
```

Review the JSON summary printed to stdout. It outputs **redacted counts only** (`candidates`, `wouldConvert`, `converted`, `markedForS3`, `unparseable`, `skipped`) and never logs filenames, URLs, public IDs, user IDs, or PHI.

### 2. Apply Migration

```bash
node --experimental-strip-types scripts/migrations/20261226-cloudinary-authenticated.ts --apply --allow-non-local --batch-size 100
```

Options:

- `--apply`: Execute Cloudinary conversions and MongoDB updates (omitted = dry-run).
- `--batch-size <n>`: Documents per MongoDB batch (`1..1000`, default `100`).
- `--limit <n>`: Cap total candidate documents processed in a single run.
- `--retry-rejected`: Re-attempt documents previously marked `storageMigrationStatus: "pending_s3_migration"`.
- `--allow-non-local`: Required when `MONGO_URI` is not `localhost` / `127.0.0.1`.

### 3. Behavior on Conversion Failure & Idempotency

- If Cloudinary `uploader.rename` (from `upload` to `authenticated`) succeeds, the script stores `storageId`, `storageResourceType`, and `storageDeliveryType: "authenticated"`, and unsets `fileUrl`.
- If Cloudinary rejects the conversion, the script keeps `fileUrl` intact and sets `storageMigrationStatus: "pending_s3_migration"` so the T2.8 S3 backfill can migrate those files without losing locators.
- Re-running the script after completion is idempotent (`candidates: 0`, `converted: 0`).

## Manual Production Verification

After running `--apply` against production:

1. Pick one migrated test/non-sensitive report's **previous** public Cloudinary URL (`https://res.cloudinary.com/<cloud_name>/<resource_type>/upload/...`) recorded before migration (do not paste real patient URLs into tickets or logs).
2. Request that old URL anonymously (without cookies, API keys, or signatures):

   ```bash
   curl -I "https://res.cloudinary.com/<cloud_name>/<resource_type>/upload/..."
   ```

   **Expected result:** HTTP `401 Unauthorized` or `404 Not Found` (Cloudinary CDN no longer serves the asset publicly; CDN invalidation was requested during `rename`).

3. Verify the authenticated owner download path still works in-app by opening the report in `/dashboard/reports` (which streams through `GET /api/reports/[id]/file` using `storage.signedReadUrl(report.storageId)` with a `<= 300` s signed URL).
4. Record the verification result (status code only, never the URL or PHI) in the corresponding `HUMAN_ACTIONS.md` item.

## Follow-up Work

- Route updates (`src/app/api/reports/ingest/route.ts`, `src/app/api/upload/route.ts`, `src/models/report.ts`) to stop persisting `fileUrl` on new reports and make `Report.fileUrl` optional are tracked separately outside T2.7's file scope.
- Full cutover and backfill to India-region S3-compatible storage happens in **T2.8**.
