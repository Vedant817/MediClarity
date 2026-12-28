# Multi-stage production Dockerfile for self-hosted MediClarity web runtime (T9.10).
# Matches deploy/compose/docker-compose.yml (non-root uid/gid 10001:10001, `node server.js`).
# Build: docker build -t mediclarity-web:local .
#
# Note: Vercel deployments do not use this Dockerfile; NEXT_OUTPUT=standalone is
# opt-in inside next.config.ts so default/Vercel builds stay unchanged.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV NEXT_OUTPUT=standalone
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Pass public compile-time config via --build-arg; never pass secrets in build args.
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=""
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN groupadd --system --gid 10001 mediclarity \
  && useradd --system --uid 10001 --gid 10001 --no-create-home mediclarity

COPY --from=builder --chown=10001:10001 /app/.next/standalone ./
COPY --from=builder --chown=10001:10001 /app/.next/static ./.next/static
COPY --from=builder --chown=10001:10001 /app/public ./public

USER 10001:10001
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]
