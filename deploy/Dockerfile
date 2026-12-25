# The web scheduler and the optional queue consumer use the same image.
# Build from the repo root: docker build -f deploy/Dockerfile -t arova .
FROM node:22-alpine AS build
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# Build-time tools, including TypeScript and Tailwind, are needed for next build.
RUN npm ci --include=dev
COPY . .
# Next's build imports the DB module; satisfy its config check with a dummy loopback URL.
# This is scoped to the build command, not the resulting container. No DB or credentials are needed.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build SCHEDULER_WORKER=off npm run build

FROM build AS runtime-files
# Next's build cache need not be copied into the deployable image.
RUN rm -rf /app/.next/cache

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# Resolve the same lock for this image's platform, retaining optional native dependencies.
RUN npm ci --omit=dev --no-audit --no-fund --cache /tmp/arova-npm-cache \
    && rm -rf /tmp/arova-npm-cache
COPY --from=runtime-files /app/.next ./.next
COPY --from=runtime-files /app/public ./public
COPY --from=runtime-files /app/next.config.ts /app/tsconfig.json /app/next-env.d.ts ./
# The queue worker, doctor, and guarded DB/recovery utilities run directly on Node.
COPY --from=runtime-files /app/src ./src
COPY --from=runtime-files /app/scripts ./scripts
COPY --from=runtime-files /app/drizzle ./drizzle
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/ready" || exit 1
# Never run schema DDL in the web process. Start Next directly so it receives stop signals.
CMD ["node", "node_modules/next/dist/bin/next", "start"]
