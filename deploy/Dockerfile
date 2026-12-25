# Arova — one container, one process. The scheduler worker starts with the server (src/instrumentation.ts),
# so as long as this container is up, routines fire on time. Build from the repo root:
#   docker build -f deploy/Dockerfile -t arova .
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# Build-time tools, including TypeScript and Tailwind, are needed for next build.
RUN npm ci --include=dev
COPY . .
# Next's build imports the DB module; satisfy its config check with a dummy loopback URL.
# This is scoped to the build command, not the resulting container. No DB or credentials are needed.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build SCHEDULER_WORKER=off npm run build
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1
# Never run schema DDL in the web process. Start Next directly so it receives stop signals.
CMD ["node", "node_modules/next/dist/bin/next", "start"]
