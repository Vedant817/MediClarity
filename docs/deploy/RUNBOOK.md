# MediClarity deployment runbook (T3.4)

Packaging for the self-hosted stack: `deploy/compose/docker-compose.yml`
(single host), `deploy/k8s/` (Kustomize), env templates in `deploy/env/`,
observability in `deploy/compose/observability.yml` (unchanged P5 stack).

## Known limitations (read first — these are current facts, not TODOs)

1. **No release image exists yet.** The repo has no `Dockerfile`; `web`/
   `worker` reference `${MEDICLARITY_IMAGE:?}` (built by release
   engineering, T9.10) and a placeholder `worker-entrypoint.js` (queue
   runtime lands in T3.5). Compose/K8s config validates today; the app
   tiers cannot boot until those land. Infra tiers (valkey, s3, ollama)
   can run standalone.
2. **Gateway runtime not wired.** `AI_PROVIDER` accepts only `ollama|groq`
   in `src/lib/env.ts` (groq refused for PHI and unconditionally in
   production). `vllm`, `litellm`, and `ocr-docling` are staged
   infrastructure for T3.1; the app does not call them yet.
3. **Production Ollama must be loopback.** `assertProductionReady`
   refuses a non-loopback `OLLAMA_BASE_URL` in production. On a compose
   host that means Ollama shares the app's network namespace (or runs on
   the host); in Kubernetes it means a sidecar in the app pod or the
   future gateway. A plain `http://ollama:11434` service URL works only
   with `NODE_ENV=development` (the dev profile below).
4. **MongoDB is external.** `MONGO_URI` must point at operator-managed
   MongoDB; no database service ships in these manifests.
5. **Images are not digest-pinned yet.** Pin every image by
   `@sha256:<digest>` at release time (the `litellm` service carries an
   explicit placeholder comment). Never deploy `:latest` with PHI.

## Prerequisites

- Docker Engine + Compose v2 (compose path) or kubectl with Kustomize
  (k8s path).
- An operator env file copied from `deploy/env/<env>.env.example` to a
  private path outside the repo (mode 0600), filled from a secret manager.
  Zero real secrets ever enter git.
- For GPU profiles: NVIDIA driver + container toolkit on the host, and a
  GPU host chosen per `GPU_HOSTING.md` (India-region for PHI).
- `mongodb`/`valkey`/`s3` targets reachable; S3 bucket pre-created
  (`S3_BUCKET`).

## Deploy — single host (Compose)

```bash
export DEPLOY_ENV=/etc/mediclarity/prod.env   # filled copy, outside repo
# CPU profile (dev/smoke; NODE_ENV=development relaxes the loopback rule):
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml --profile cpu up -d
# GPU profile (adds vllm + ocr-docling on a GPU host):
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml --profile gpu --profile litellm up -d
# Observability (separate existing stack, loopback ports only):
docker compose -f deploy/compose/observability.yml up -d
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml ps
```

All published ports bind to loopback by default (`*_BIND=127.0.0.1:...`);
put TLS termination / a reverse proxy in front — never publish these ports
on a public interface directly. Health: `GET /api/health` on web (liveness
without `HEALTH_PROBE_SECRET`; readiness-style full check with the
`x-health-secret` header, see `.env.example`).

## Deploy — Kubernetes (Kustomize)

```bash
kubectl create namespace mediclarity --dry-run=client -o yaml | kubectl apply -f -
# Secret is operator-created from the prod env file, never committed:
kubectl -n mediclarity create secret generic mediclarity-secrets \
  --from-env-file=/etc/mediclarity/prod.env
kubectl apply -k deploy/k8s/
kubectl -n mediclarity rollout status deploy/web
```

Operator-provided pieces the manifests assume: valkey/s3/mongodb pods or
managed endpoints labelled `app: valkey|s3|mongodb`, an ingress controller
in `ingress-nginx`, KEDA operator (for `keda-scaledobject.yaml`), and a GPU
node labelled `mediclarity/gpu=true` for `vllm`. Replace the
`REPLACE_WITH_RELEASE_DIGEST` / `REPLACE_WITH_VLLM_MODEL_ID` placeholders
(in `web-deployment.yaml`, `worker-deployment.yaml`, `configmap.yaml`)
before applying anywhere real. The worker Deployment will CrashLoop until
the T3.5 entrypoint exists (see limitation 1) — do not "fix" it by
pointing it at the web server.

## CPU-profile smoke verification

Purpose: prove the CPU-profile infrastructure path works before trusting
any GPU/promotion claim. Run on the target host class, record the output
in the change notes; do not paste secrets into tickets.

```bash
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml --profile cpu config >/dev/null && echo CONFIG_OK
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml --profile cpu up -d valkey s3 ollama
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml --profile cpu ps
# Expect: valkey/s3/ollama healthy (healthchecks in the compose file).
curl -fsS http://127.0.0.1:11434/api/tags >/dev/null && echo OLLAMA_OK
# S3 check in-network (the path app tiers actually use; host-loopback curl
# behaviour varies by Docker host platform - record what you observed):
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml exec s3 wget -qO- http://127.0.0.1:8333/ | grep ListAllMyBucketsResult && echo S3_OK
# Pull the configured model, then confirm it answers (no PHI in smoke prompts):
docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml exec ollama ollama pull "$OLLAMA_MODEL"
curl -fsS http://127.0.0.1:11434/api/generate -d '{"model":"'"$OLLAMA_MODEL"'","prompt":"Reply with the single word: ok","stream":false}'
```

Then, if a release image exists, add `web` and verify
`curl -fsS http://127.0.0.1:3000/api/health`. GPU-profile smoke is the same
sequence plus `--profile gpu` and, for vLLM, a request to
`http://127.0.0.1:8000/health` and one `/v1/chat/completions` call with a
synthetic prompt. Record which steps actually ran; anything not run is
**UNVERIFIED**, never "verified".

## Rollback

Compose: set `MEDICLARITY_IMAGE` to the previous release digest in the
operator env file, then
`docker compose --env-file "$DEPLOY_ENV" -f deploy/compose/docker-compose.yml up -d web worker`.
Kubernetes: `kubectl -n mediclarity rollout undo deploy/web` (and
`deploy/worker`), then confirm `rollout status`. Data-tier rollback is
separate: never downgrade MongoDB/S3 data with an app rollback — restore
from backup per the backup runbook if the schema moved. Rollback of a
model change is covered under "Model swap".

## Model swap

1. Change exactly one variable: `OLLAMA_MODEL` (CPU) or `VLLM_MODEL`
   (+ `--max-model-len`/`--gpu-memory-utilization` if the new model's
   context/memory budget differs — see `GPU_HOSTING.md`).
2. Pull/restart only that tier:
   `docker compose up -d ollama` (after `ollama pull <model>`) or
   `docker compose up -d vllm`; in Kubernetes edit `configmap.yaml` and
   `kubectl -n mediclarity rollout restart deploy/vllm`.
3. Re-run the eval suites for extraction/summary quality before promoting
   the change to production traffic. A quantization or context change is
   a model change for eval purposes.
4. Keep the previous model pulled until the new one passes; rollback is
   step 1 in reverse. Record model id, quantization, context length, and
   eval verdict in the release note.

## Scaling

- Compose (single host): scale only stateless tiers and only within host
  capacity — `docker compose up -d --scale worker=2` style changes are
  bounded by the `deploy.resources` limits in the file. GPU tiers do not
  scale horizontally on one card.
- Kubernetes: `web` scales via replicas/HPA against the `web` Deployment;
  `worker` scales from zero via KEDA (`keda-scaledobject.yaml`, queue
  depth trigger — update `listName` when the T3.5 queue key is final);
  `vllm` stays at 1 replica per GPU node (add nodes, not replicas, for
  more inference capacity). PDBs in `pdb.yaml` protect voluntary
  disruptions for web/worker.

## Incident steps

1. **Contain first.** Per-task AI kill switches (`AI_KILL_EXTRACT`,
   `AI_KILL_SUMMARY`, …) and `FLAG_KILL_SWITCHES` in `src/lib/env.ts` /
   `.env.example` disable a misbehaving AI/feature surface without a
   deploy. Core lab-document flows are never flag-gated.
2. **Read health, don't guess.** `docker compose ps` + service logs, or
   `kubectl -n mediclarity get pods` / `describe` / logs. Check
   `/api/health` and each tier's healthcheck endpoint (compose file).
3. **Roll back** (above) if a deploy or model change preceded the fault.
4. **Protect PHI in handling:** logs and tickets never include report
   contents, OCR text, or secrets. If PHI exposure is suspected, stop,
   preserve evidence, and escalate through the human-actions queue —
   do not improvise notifications.
5. **Clinical-safety copy is not an incident knob:** critical-value and
   red-flag messaging ("contact your doctor / emergency services (112
   in India)") must never be disabled or softened during an incident.
6. Record timeline, root cause, and the exact verification command/output
   that proved recovery. Anything not actually run is **UNVERIFIED**.
