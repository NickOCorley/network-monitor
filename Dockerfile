# Overhead Zero standard Dockerfile for Next.js client sites (template version 1).
# COPY VERBATIM to the client repo root. Requires `output: "standalone"` in next.config.ts.
# Uses npm; if the client repo uses pnpm/yarn, change only the two install/build lines.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:24-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time env (App Platform passes RUN_AND_BUILD_TIME vars as build args)
ARG OZ_PLATFORM_URL
ARG NEXT_PUBLIC_OZ_SITE_KEY
ENV OZ_PLATFORM_URL=${OZ_PLATFORM_URL} \
    NEXT_PUBLIC_OZ_SITE_KEY=${NEXT_PUBLIC_OZ_SITE_KEY}
RUN npm run build

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 8080
CMD ["node", "server.js"]
