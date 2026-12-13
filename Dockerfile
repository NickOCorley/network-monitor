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
# setcap: the app (not root) may listen on UDP 514 and 162 for syslog and traps, also on the
# server's own network (LAN mode), where ports below 1024 otherwise need root.
# tshark: the Captures page reads capture files with it. dumpcap (same package) records them in the
# "capture" container, which runs this image with CAP_NET_RAW and CAP_NET_ADMIN: the app user may
# run it (wireshark group), and it gets only those two capabilities. The portal never runs dumpcap.
RUN apk add --no-cache openssl iputils-tracepath libcap-utils tshark \
 && setcap cap_net_bind_service=+ep "$(readlink -f "$(command -v node)")" \
 && setcap cap_net_raw,cap_net_admin=eip /usr/bin/dumpcap \
 && apk del libcap-utils \
 && addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs \
 && addgroup nextjs wireshark \
 && mkdir -p /app/tls /captures && chown nextjs:nodejs /app/tls /captures && chmod 0700 /app/tls && chmod 0750 /captures
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/server/https.mjs ./https.mjs
# https.mjs makes its self-signed certificate with openssl here; self-signed.mjs is the Windows way.
COPY --from=builder --chown=nextjs:nodejs /app/server/self-signed.mjs ./self-signed.mjs
# The capture container's agent (see compose.yaml).
COPY --from=builder --chown=nextjs:nodejs /app/server/capture.mjs ./capture.mjs
USER nextjs
EXPOSE 8080
# HTTPS (and plain HTTP redirected to it) on $PORT; Next.js on a private port behind it.
CMD ["node", "https.mjs"]
