# SeaweedFS S3: authenticated, versioned bucket provisioning

F-P13-10. The base stack in `docker-compose.yml` runs SeaweedFS as
`server -s3` **without** `-s3.config`. SeaweedFS ignores the
`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` environment variables (the app
reads those itself, `src/lib/storage.ts`), so the base stack serves S3
**anonymously**, protected only by its default loopback bind
(`127.0.0.1:8333`). Provision the steps below for any deployment where the
S3 port is reachable from anything beyond the operator's own loopback, and
for production generally (`HA-012`: private, **versioned** buckets).

## 1. Write the S3 identity/bucket config (outside the repo)

`seaweedfs-s3.json.example` next to this file is the config template: one
identity (`mediclarity-app`, actions `Read`/`Write`/`List` — the Get/Put/
Delete/List operations `src/lib/storage.ts` performs; no `Admin`), owning
the one application bucket. Copy it to the operator-only path and fill the
three `CHANGE_ME_…` values from the deployment env file
(`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`):

```bash
cp deploy/compose/seaweedfs-s3.json.example /etc/mediclarity/seaweedfs-s3.json
chmod 600 /etc/mediclarity/seaweedfs-s3.json
# edit the three CHANGE_ME_FROM_S3_* values in place; never commit this file
python3 -m json.tool /etc/mediclarity/seaweedfs-s3.json > /dev/null && echo JSON-OK
```

## 2. Start SeaweedFS with the config

```bash
docker compose -f deploy/compose/docker-compose.yml \
  -f deploy/compose/docker-compose.seaweedfs-auth.yml up -d s3
```

The override mounts the file read-only at `/config/s3.json` and adds
`-s3.config=/config/s3.json` to the server command. Set
`SEAWEEDFS_S3_CONFIG_FILE` if the config lives somewhere else.

## 3. Create the bucket and enable versioning

The app auto-creates a missing bucket (`ensureBucket`,
`src/lib/storage.ts`) but without versioning, so pre-create it and enable
versioning explicitly. With the AWS CLI against the loopback port (the
host-published port is `${S3_BIND:-127.0.0.1:8333}`):

```bash
export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
aws --endpoint-url http://127.0.0.1:8333 s3api create-bucket \
  --bucket "$S3_BUCKET" --region ap-south-1 \
  --create-bucket-configuration LocationConstraint=ap-south-1
aws --endpoint-url http://127.0.0.1:8333 s3api put-bucket-versioning \
  --bucket "$S3_BUCKET" \
  --versioning-configuration Status=Enabled
aws --endpoint-url http://127.0.0.1:8333 s3api get-bucket-versioning --bucket "$S3_BUCKET"
# expect: { "Status": "Enabled" }
```

(`BucketAlreadyOwnedByYou` on create means the bucket already exists —
continue to the versioning step.)

## 4. Verify authentication is actually enforced

```bash
curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:8333/$S3_BUCKET"
# expect: 403 (anonymous denied; 200/400 means -s3.config is not in effect)
```

Then confirm the signed path from the app side (boot the stack, upload a
synthetic staging report, read it back through its signed URL) before
pointing production traffic at it. For an AWS S3 / MinIO replacement store
this whole file is unnecessary — set `S3_ENDPOINT` to that store and drop
the `s3` service (`HA-012`).

## 5. Staged-upload expiry (defense in depth)

Resumable-upload chunk objects live under `uploads/<sessionId>/<index>.part`
and upload sessions expire after 24h. The app's retention cron sweeps
expired S3 sessions (objects first, then the session doc), but also add a
bucket lifecycle rule for the `uploads/` prefix so abandoned objects are
bounded even if the cron is down:

```json
{
  "Rules": [
    {
      "ID": "expire-staged-uploads",
      "Status": "Enabled",
      "Filter": { "Prefix": "uploads/" },
      "Expiration": { "Days": 2 }
    }
  ]
}
```

Apply with your S3 client's lifecycle API (`aws s3api put-bucket-lifecycle`
or MinIO equivalent). Two days gives the app sweep a full day of margin
over the 24h session TTL before the store itself reclaims bytes.
