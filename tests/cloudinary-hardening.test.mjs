// T2.7 — Cloudinary short-term hardening unit and migration tests.
import { test } from "node:test";
import assert from "node:assert/strict";

// Serialize env-mutating tests because node:test runs tests concurrently by default.
let envLock = Promise.resolve();
function withEnv(values, run) {
  const scheduled = envLock.then(async () => {
    const previous = {};
    for (const [key, value] of Object.entries(values)) {
      previous[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  envLock = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

function createMockSdk(overrides = {}) {
  const calls = {
    config: [],
    upload: [],
    destroy: [],
    rename: [],
    explicit: [],
    privateDownloadUrl: [],
    url: [],
  };

  const sdk = {
    config(opts) {
      calls.config.push(opts);
      return opts;
    },
    uploader: {
      async upload(dataUri, options) {
        calls.upload.push({ dataUri, options });
        if (overrides.onUpload) return overrides.onUpload(dataUri, options);
        return {
          public_id: "med_insight/random_generated_id",
          secure_url:
            "https://res.cloudinary.com/mediclarity-test/image/authenticated/v1/med_insight/random_generated_id.pdf",
          resource_type: "image",
          format: "pdf",
          bytes: 128,
          created_at: "2026-12-26T00:00:00Z",
          type: options?.type ?? "authenticated",
        };
      },
      async destroy(publicId, options) {
        calls.destroy.push({ publicId, options });
        if (overrides.onDestroy) return overrides.onDestroy(publicId, options);
        return { result: "ok" };
      },
      async rename(fromId, toId, options) {
        calls.rename.push({ fromId, toId, options });
        if (overrides.onRename) return overrides.onRename(fromId, toId, options);
        return { public_id: toId, type: options?.to_type ?? "authenticated" };
      },
      async explicit(publicId, options) {
        calls.explicit.push({ publicId, options });
        if (overrides.onExplicit) return overrides.onExplicit(publicId, options);
        return { public_id: publicId, type: options?.type ?? "authenticated" };
      },
    },
    url(publicId, options) {
      calls.url.push({ publicId, options });
      if (overrides.onUrl) return overrides.onUrl(publicId, options);
      const resourceType = options?.resource_type ?? "image";
      return `https://res.cloudinary.com/mediclarity-test/${resourceType}/${options?.type ?? "authenticated"}/s--signedsig--/${publicId}?expires_at=${options?.expires_at ?? ""}`;
    },
    utils: overrides.withoutPrivateDownload
      ? {}
      : {
          private_download_url(publicId, format, options) {
            calls.privateDownloadUrl.push({ publicId, format, options });
            if (overrides.onPrivateDownloadUrl) {
              return overrides.onPrivateDownloadUrl(publicId, format, options);
            }
            const resourceType = options?.resource_type ?? "image";
            return `https://api.cloudinary.com/v1_1/mediclarity-test/${resourceType}/download?public_id=${encodeURIComponent(publicId)}&type=${encodeURIComponent(String(options?.type ?? ""))}&expires_at=${encodeURIComponent(String(options?.expires_at ?? ""))}&api_key=test_key&signature=deadbeef1234`;
          },
        },
  };

  return { sdk, calls };
}

test("upload forces type=authenticated, use_filename=false, unique_filename=true and strips filename_override", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      CLOUDINARY_CLOUD_NAME: "mediclarity-test",
      CLOUDINARY_API_KEY: "test_key",
      CLOUDINARY_API_SECRET: "test_secret",
    },
    async () => {
      const { createCloudinaryClient } = await import("../src/lib/cloudinary.ts");
      const { sdk, calls } = createMockSdk();
      const client = createCloudinaryClient({ sdk, fixturesEnabled: () => false });

      const result = await client.uploader.upload("data:application/pdf;base64,JVBERi0x", {
        folder: "med_insight",
        resource_type: "auto",
        type: "upload",
        use_filename: true,
        unique_filename: false,
        filename_override: "patient-john-doe-cbc.pdf",
      });

      assert.equal(calls.upload.length, 1);
      const sentOptions = calls.upload[0].options;
      assert.equal(sentOptions.type, "authenticated");
      assert.equal(sentOptions.use_filename, false);
      assert.equal(sentOptions.unique_filename, true);
      assert.equal("filename_override" in sentOptions, false);
      assert.equal(sentOptions.folder, "med_insight");
      assert.equal(sentOptions.resource_type, "auto");
      assert.equal(result.public_id, "med_insight/random_generated_id");
    },
  );
});

test("destroy defaults to type=authenticated and allows explicit override for legacy upload cleanup", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      CLOUDINARY_CLOUD_NAME: "mediclarity-test",
      CLOUDINARY_API_KEY: "test_key",
      CLOUDINARY_API_SECRET: "test_secret",
    },
    async () => {
      const { createCloudinaryClient } = await import("../src/lib/cloudinary.ts");
      const { sdk, calls } = createMockSdk();
      const client = createCloudinaryClient({ sdk, fixturesEnabled: () => false });

      await client.uploader.destroy("med_insight/auth_asset", { resource_type: "image" });
      await client.uploader.destroy("med_insight/legacy_asset", {
        resource_type: "image",
        type: "upload",
      });

      assert.equal(calls.destroy.length, 2);
      assert.equal(calls.destroy[0].options.type, "authenticated");
      assert.equal(calls.destroy[1].options.type, "upload");
    },
  );
});

test("signedReadUrl clamps TTL to <= 300s, includes signature, and refuses unsigned/public URLs", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      CLOUDINARY_CLOUD_NAME: "mediclarity-test",
      CLOUDINARY_API_KEY: "test_key",
      CLOUDINARY_API_SECRET: "test_secret",
    },
    async () => {
      const { createCloudinaryClient, MAX_SIGNED_URL_TTL_SECONDS } =
        await import("../src/lib/cloudinary.ts");
      assert.equal(MAX_SIGNED_URL_TTL_SECONDS, 300);

      const fixedNowMs = 1_700_000_000_000;
      const fixedNowSec = 1_700_000_000;

      // 1) private_download_url path with excessive TTL clamped to 300s
      const mockA = createMockSdk();
      const clientA = createCloudinaryClient({
        sdk: mockA.sdk,
        now: () => fixedNowMs,
        fixturesEnabled: () => false,
      });
      const signedA = clientA.signedReadUrl("med_insight/report_1", {
        ttlSeconds: 3600,
        resourceType: "raw",
      });
      const parsedA = new URL(signedA);
      assert.equal(parsedA.protocol, "https:");
      assert.equal(parsedA.searchParams.get("type"), "authenticated");
      assert.equal(parsedA.searchParams.get("expires_at"), String(fixedNowSec + 300));
      assert.ok(parsedA.searchParams.get("signature"), "signature query param must be present");

      // 2) Short TTL (< 300s) is preserved
      const signedShort = clientA.signedReadUrl("med_insight/report_1", { ttlSeconds: 60 });
      const parsedShort = new URL(signedShort);
      assert.equal(parsedShort.searchParams.get("expires_at"), String(fixedNowSec + 60));

      // 3) url() fallback when private_download_url is unavailable
      const mockB = createMockSdk({ withoutPrivateDownload: true });
      const clientB = createCloudinaryClient({
        sdk: mockB.sdk,
        now: () => fixedNowMs,
        fixturesEnabled: () => false,
      });
      const signedB = clientB.signedReadUrl("med_insight/report_2", { ttlSeconds: 999 });
      assert.match(signedB, /\/authenticated\/s--signedsig--\//);
      assert.equal(mockB.calls.url[0].options.sign_url, true);
      assert.equal(mockB.calls.url[0].options.secure, true);
      assert.equal(mockB.calls.url[0].options.type, "authenticated");
      assert.equal(mockB.calls.url[0].options.expires_at, fixedNowSec + 300);

      // 4) Refuses to return an unsigned or public Cloudinary URL
      const mockBadPublic = createMockSdk({
        onPrivateDownloadUrl: () =>
          "https://res.cloudinary.com/mediclarity-test/image/upload/v1/med_insight/leak.pdf",
      });
      const clientBadPublic = createCloudinaryClient({
        sdk: mockBadPublic.sdk,
        fixturesEnabled: () => false,
      });
      assert.throws(() => clientBadPublic.signedReadUrl("med_insight/leak"), /unsigned or public/i);

      const mockUnsigned = createMockSdk({
        withoutPrivateDownload: true,
        onUrl: () =>
          "https://res.cloudinary.com/mediclarity-test/image/authenticated/v1/med_insight/no_sig.pdf",
      });
      const clientUnsigned = createCloudinaryClient({
        sdk: mockUnsigned.sdk,
        fixturesEnabled: () => false,
      });
      assert.throws(
        () => clientUnsigned.signedReadUrl("med_insight/no_sig"),
        /unsigned or public/i,
      );
    },
  );
});

test("isPublicCloudinaryUrl and redactPersistedUrl handle public, authenticated, and non-Cloudinary URLs", async () => {
  const { isPublicCloudinaryUrl, redactPersistedUrl, parseCloudinaryLegacyUrl } =
    await import("../src/lib/cloudinary.ts");

  assert.equal(
    isPublicCloudinaryUrl(
      "https://res.cloudinary.com/mediclarity-test/image/upload/v1700000000/med_insight/abc.pdf",
    ),
    true,
  );
  assert.equal(
    isPublicCloudinaryUrl(
      "http://res.cloudinary.com/mediclarity-test/raw/upload/med_insight/a.pdf",
    ),
    true,
  );
  assert.equal(
    isPublicCloudinaryUrl("https://res.cloudinary.com/mediclarity-test/upload/med_insight/a.png"),
    true,
  );
  assert.equal(
    isPublicCloudinaryUrl(
      "https://res.cloudinary.com/mediclarity-test/image/authenticated/s--abc--/v1/med_insight/a.pdf",
    ),
    false,
  );
  assert.equal(
    isPublicCloudinaryUrl(
      "https://res.cloudinary.com/mediclarity-test/image/private/s--abc--/v1/med_insight/a.pdf",
    ),
    false,
  );
  assert.equal(
    isPublicCloudinaryUrl("https://s3.ap-south-1.amazonaws.com/bucket/reports/file.pdf"),
    false,
  );
  assert.equal(isPublicCloudinaryUrl("file:///tmp/report.pdf"), false);
  assert.equal(isPublicCloudinaryUrl(""), false);
  assert.equal(isPublicCloudinaryUrl(null), false);

  const parsedImage = parseCloudinaryLegacyUrl(
    "https://res.cloudinary.com/mediclarity-test/image/upload/v1700000000/med_insight/abc.pdf",
  );
  assert.deepEqual(parsedImage, {
    cloudName: "mediclarity-test",
    resourceType: "image",
    publicId: "med_insight/abc",
    format: "pdf",
  });

  const parsedRaw = parseCloudinaryLegacyUrl(
    "https://res.cloudinary.com/mediclarity-test/raw/upload/v1700000000/med_insight/rawfile.pdf",
  );
  assert.deepEqual(parsedRaw, {
    cloudName: "mediclarity-test",
    resourceType: "raw",
    publicId: "med_insight/rawfile.pdf",
    format: "pdf",
  });

  const uploadResult = {
    public_id: "med_insight/xyz",
    secure_url: "https://res.cloudinary.com/mediclarity-test/image/authenticated/v1/xyz.pdf",
    resource_type: "image",
    format: "pdf",
    bytes: 42,
    created_at: "2026-12-26T00:00:00Z",
  };
  const redacted = redactPersistedUrl(uploadResult);
  assert.equal(redacted.public_id, "med_insight/xyz");
  assert.equal(redacted.secure_url, "");
  assert.equal(new URL(uploadResult.secure_url).hostname, "res.cloudinary.com");
});

test("storage.signedReadUrl wires Cloudinary signed URLs safely and enforces <= 300s on S3 too", async () => {
  const { setCloudinarySdk } = await import("../src/lib/cloudinary.ts");
  const { storage } = await import("../src/lib/storage.ts");

  await withEnv(
    {
      NODE_ENV: "test",
      STORAGE_PROVIDER: "cloudinary",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      CLOUDINARY_CLOUD_NAME: "mediclarity-test",
      CLOUDINARY_API_KEY: "test_key",
      CLOUDINARY_API_SECRET: "test_secret",
    },
    async () => {
      const { sdk, calls } = createMockSdk();
      setCloudinarySdk(sdk);
      try {
        const url = await storage.signedReadUrl("med_insight/stored_report", { ttlSeconds: 900 });
        const parsed = new URL(url);
        assert.equal(parsed.searchParams.get("type"), "authenticated");
        assert.ok(parsed.searchParams.get("signature"));
        const expiresAt = Number(parsed.searchParams.get("expires_at"));
        const nowSec = Math.floor(Date.now() / 1000);
        assert.ok(expiresAt <= nowSec + 301 && expiresAt >= nowSec + 290);
        assert.equal(calls.privateDownloadUrl.length, 1);
      } finally {
        setCloudinarySdk(null);
      }
    },
  );

  // Fixtures mode returns "" safely without calling Cloudinary
  await withEnv(
    {
      NODE_ENV: "development",
      STORAGE_PROVIDER: "cloudinary",
      ALLOW_DEVELOPMENT_FIXTURES: "true",
    },
    async () => {
      const url = await storage.signedReadUrl("med_insight/fixture-id");
      assert.equal(url, "");
    },
  );

  // Signing error returns "" safely
  await withEnv(
    {
      NODE_ENV: "test",
      STORAGE_PROVIDER: "cloudinary",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      CLOUDINARY_CLOUD_NAME: undefined,
    },
    async () => {
      setCloudinarySdk(null);
      const url = await storage.signedReadUrl("med_insight/missing-config");
      assert.equal(url, "");
    },
  );

  // S3 path keeps working and enforces <= 300s (X-Amz-Expires=300)
  await withEnv(
    {
      NODE_ENV: "test",
      STORAGE_PROVIDER: "s3",
      ALLOW_DEVELOPMENT_FIXTURES: "false",
      S3_ENDPOINT: "http://127.0.0.1:9999",
      S3_BUCKET: "mediclarity-test",
      S3_ACCESS_KEY_ID: "test-access",
      S3_SECRET_ACCESS_KEY: "test-secret",
      S3_REGION: "us-east-1",
    },
    async () => {
      const url = await storage.signedReadUrl("reports/sample.pdf", { ttlSeconds: 3600 });
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("X-Amz-Expires"), "300");
      assert.ok(parsed.searchParams.has("X-Amz-Signature"));
    },
  );
});

function createInMemoryReportModel(initialDocs) {
  const docs = initialDocs.map((doc) => ({ ...doc }));
  const matchesQuery = (doc, query) => {
    for (const [key, cond] of Object.entries(query)) {
      const val = doc[key];
      if (cond && typeof cond === "object" && !Array.isArray(cond)) {
        if ("$type" in cond && cond.$type === "string" && typeof val !== "string") return false;
        if ("$regex" in cond && !(typeof val === "string" && cond.$regex.test(val))) return false;
        if ("$ne" in cond && val === cond.$ne) return false;
        if ("$gt" in cond && !(String(val) > String(cond.$gt))) return false;
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  };

  return {
    docs,
    find(query) {
      let rows = docs.filter((d) => matchesQuery(d, query));
      const chain = {
        sort(spec) {
          const dir = spec._id ?? 1;
          rows = [...rows].sort((a, b) =>
            String(a._id) < String(b._id) ? -dir : String(a._id) > String(b._id) ? dir : 0,
          );
          return chain;
        },
        limit(n) {
          rows = rows.slice(0, n);
          return chain;
        },
        select() {
          return chain;
        },
        async lean() {
          return rows.map((r) => ({ ...r }));
        },
      };
      return chain;
    },
    async updateOne(filter, update) {
      const target = docs.find((d) => d._id === filter._id);
      if (!target) return { matchedCount: 0, modifiedCount: 0 };
      if (update.$set) Object.assign(target, update.$set);
      if (update.$unset) {
        for (const key of Object.keys(update.$unset)) delete target[key];
      }
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}

test("migration script: dry-run makes zero mutations; apply converts, clears fileUrl, marks rejected for S3, is idempotent, and logs no URLs/PHI", async () => {
  const { migrateCloudinaryAuthenticated, parseMigrationArgs } =
    await import("../scripts/migrations/20261226-cloudinary-authenticated.ts");

  assert.deepEqual(parseMigrationArgs([]), {
    apply: false,
    batchSize: 100,
    limit: 0,
    retryRejected: false,
    allowNonLocal: false,
  });
  assert.deepEqual(parseMigrationArgs(["--apply", "--batch-size", "50", "--limit", "10"]), {
    apply: true,
    batchSize: 50,
    limit: 10,
    retryRejected: false,
    allowNonLocal: false,
  });

  const secretUrl1 =
    "https://res.cloudinary.com/mediclarity-test/image/upload/v1700000001/med_insight/Patient_John_Doe_CBC.pdf";
  const secretUrl2 =
    "https://res.cloudinary.com/mediclarity-test/raw/upload/v1700000002/med_insight/patient-jane-lipid.pdf";
  const secretUrl3 =
    "https://res.cloudinary.com/mediclarity-test/image/upload/v1700000003/med_insight/rejected-asset.pdf";
  const alreadyAuthUrl =
    "https://res.cloudinary.com/mediclarity-test/image/authenticated/s--sig--/v1/med_insight/already.pdf";

  const reportModel = createInMemoryReportModel([
    {
      _id: "000000000000000000000001",
      userId: "user_1",
      fileUrl: secretUrl1,
      summary: "Summary 1",
      ocr: "OCR 1",
    },
    {
      _id: "000000000000000000000002",
      userId: "user_1",
      fileUrl: secretUrl2,
      storageId: "med_insight/patient-jane-lipid.pdf",
      storageResourceType: "raw",
      summary: "Summary 2",
      ocr: "OCR 2",
    },
    {
      _id: "000000000000000000000003",
      userId: "user_2",
      fileUrl: secretUrl3,
      summary: "Summary 3",
      ocr: "OCR 3",
    },
    {
      _id: "000000000000000000000004",
      userId: "user_2",
      fileUrl: alreadyAuthUrl,
      storageId: "med_insight/already",
      summary: "Summary 4",
      ocr: "OCR 4",
    },
  ]);

  const { sdk, calls } = createMockSdk({
    onRename(fromId) {
      if (fromId === "med_insight/rejected-asset") {
        throw new Error("Cloudinary rejected conversion");
      }
      return { public_id: fromId, type: "authenticated" };
    },
  });

  // 1) Dry-run makes ZERO mutations (both Cloudinary and Mongo)
  const dryRunReport = await migrateCloudinaryAuthenticated({
    apply: false,
    batchSize: 2,
    sdk,
    reportModel,
    databaseLabel: "mongodb://***@127.0.0.1/cloudinary-migration",
  });
  assert.equal(dryRunReport.mode, "dry-run");
  assert.equal(dryRunReport.candidates, 3);
  assert.equal(dryRunReport.wouldConvert, 3);
  assert.equal(dryRunReport.converted, 0);
  assert.equal(dryRunReport.markedForS3, 0);
  assert.equal(calls.rename.length, 0, "dry-run must not call Cloudinary");

  const afterDryRun = reportModel.docs[0];
  assert.equal(afterDryRun.fileUrl, secretUrl1, "dry-run must not modify DB");
  assert.equal(afterDryRun.storageId, undefined);

  // Verify no raw filenames, URLs, public_ids, or PHI appear in output report
  const dryRunJson = JSON.stringify(dryRunReport);
  for (const sensitive of [
    "Patient_John_Doe",
    "patient-jane",
    "rejected-asset",
    "res.cloudinary.com",
    "user_1",
    "Summary 1",
    "OCR 1",
  ]) {
    assert.equal(dryRunJson.includes(sensitive), false, `report leaked ${sensitive}`);
  }

  // 2) Apply converts doc1 + doc2, clears fileUrl, marks doc3 pending_s3_migration
  const applyReport = await migrateCloudinaryAuthenticated({
    apply: true,
    batchSize: 2,
    sdk,
    reportModel,
    databaseLabel: "mongodb://***@127.0.0.1/cloudinary-migration",
  });
  assert.equal(applyReport.mode, "apply");
  assert.equal(applyReport.candidates, 3);
  assert.equal(applyReport.converted, 2);
  assert.equal(applyReport.markedForS3, 1);
  assert.equal(applyReport.unparseable, 0);
  assert.equal(calls.rename.length, 3);
  assert.deepEqual(calls.rename[0], {
    fromId: "med_insight/Patient_John_Doe_CBC",
    toId: "med_insight/Patient_John_Doe_CBC",
    options: {
      type: "upload",
      to_type: "authenticated",
      resource_type: "image",
      invalidate: true,
      overwrite: false,
    },
  });
  assert.deepEqual(calls.rename[1], {
    fromId: "med_insight/patient-jane-lipid.pdf",
    toId: "med_insight/patient-jane-lipid.pdf",
    options: {
      type: "upload",
      to_type: "authenticated",
      resource_type: "raw",
      invalidate: true,
      overwrite: false,
    },
  });

  const updated1 = reportModel.docs[0];
  assert.equal(updated1.fileUrl, undefined);
  assert.equal(updated1.storageId, "med_insight/Patient_John_Doe_CBC");
  assert.equal(updated1.storageResourceType, "image");
  assert.equal(updated1.storageDeliveryType, "authenticated");

  const updated2 = reportModel.docs[1];
  assert.equal(updated2.fileUrl, undefined);
  assert.equal(updated2.storageId, "med_insight/patient-jane-lipid.pdf");
  assert.equal(updated2.storageResourceType, "raw");

  const updated3 = reportModel.docs[2];
  assert.equal(updated3.fileUrl, secretUrl3, "rejected report keeps fileUrl for S3 migration");
  assert.equal(updated3.storageMigrationStatus, "pending_s3_migration");
  assert.equal(updated3.storageId, "med_insight/rejected-asset");

  const untouched4 = reportModel.docs[3];
  assert.equal(untouched4.fileUrl, alreadyAuthUrl);

  const applyJson = JSON.stringify(applyReport);
  for (const sensitive of [
    "Patient_John_Doe",
    "patient-jane",
    "rejected-asset",
    "res.cloudinary.com",
    "user_1",
  ]) {
    assert.equal(applyJson.includes(sensitive), false, `apply report leaked ${sensitive}`);
  }

  // 3) Re-running apply is idempotent (0 candidates, 0 Cloudinary calls)
  const rerunReport = await migrateCloudinaryAuthenticated({
    apply: true,
    batchSize: 2,
    sdk,
    reportModel,
    databaseLabel: "mongodb://***@127.0.0.1/cloudinary-migration",
  });
  assert.equal(rerunReport.candidates, 0);
  assert.equal(rerunReport.converted, 0);
  assert.equal(rerunReport.markedForS3, 0);
  assert.equal(calls.rename.length, 3, "idempotent rerun makes zero Cloudinary calls");
});
