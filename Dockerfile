# Acoustic Sense web app + API + MQTT ingestion worker (Next.js 16).
# Node 24 (not the Node 20 named in the SRDS): package.json requires node >= 24.7 for argon2id hashing.
# Single runtime image that keeps dev dependencies, so `npm run seed` and `npm run create-admin`
# (which use tsx) can be run inside the container with `docker compose exec app ...`.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app /app
RUN chown node:node /app
USER node
EXPOSE 3000
# Liveness: /api/health answers 200 when the API and the database work (503 when the database is down).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
