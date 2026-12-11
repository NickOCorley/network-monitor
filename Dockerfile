# Based on the Overhead Zero standard Dockerfile for Next.js client sites (template version 1), plus
# HTTPS: server/https.mjs runs in front of the standalone server.js (see that file), and openssl
# makes the self-signed certificate. Requires `output: "standalone"` in next.config.ts.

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
RUN apk add --no-cache openssl \
 && addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs \
 && mkdir -p /app/tls && chown nextjs:nodejs /app/tls && chmod 0700 /app/tls
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/server/https.mjs ./https.mjs
USER nextjs
EXPOSE 8080
# HTTPS (and plain HTTP redirected to it) on $PORT; Next.js on a private port behind it.
CMD ["node", "https.mjs"]
