FROM --platform=$BUILDPLATFORM node:24-slim AS base
WORKDIR /app

FROM base AS dev
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY . .

FROM dev AS build
RUN npm run build

FROM build AS package-build
RUN mkdir -p dist/package && npm pack --pack-destination dist/package

FROM scratch AS package
COPY --from=package-build /app/dist/package/*.tgz /

FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-fund --no-audit

FROM node:24-slim AS runtime
LABEL org.opencontainers.image.title="Docket" \
    org.opencontainers.image.description="A background job queue that needs nothing but PostgreSQL." \
    org.opencontainers.image.source="https://github.com/Tommasv/docket" \
    org.opencontainers.image.licenses="MIT" \
    org.opencontainers.image.version="0.1.0"
ENV NODE_ENV=production \
    DOCKET_LISTEN_HOST=0.0.0.0 \
    DOCKET_PORT=4600
WORKDIR /opt/docket
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN printf '#!/bin/sh\nexec node /opt/docket/dist/src/cli/main.js "$@"\n' > /usr/local/bin/docket \
    && chmod +x /usr/local/bin/docket
USER node
EXPOSE 4600
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=10 \
    CMD node -e "fetch('http://127.0.0.1:' + process.env.DOCKET_PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["docket", "dashboard"]
