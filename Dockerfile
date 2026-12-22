FROM node:22-bookworm-slim AS build
WORKDIR /workspace

RUN npm install --global pnpm@12.7.0

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @edgeless/shared build
ARG VITE_TLDRAW_LICENSE_KEY=""
RUN VITE_TLDRAW_LICENSE_KEY="$VITE_TLDRAW_LICENSE_KEY" pnpm --filter @edgeless/web build
RUN pnpm --filter @edgeless/server build \
    && pnpm --filter @edgeless/server deploy --prod --legacy /prod/server \
    && cd /prod/server \
    && test -f dist/index.js \
    && node --input-type=module -e "import { realpathSync } from 'node:fs'; const url = import.meta.resolve('@edgeless/shared'); if (!realpathSync(new URL(url)).startsWith('/prod/server/')) process.exit(1); await import(url); const { default: sharp } = await import('sharp'); await sharp(Buffer.from([0, 0, 0]), { raw: { width: 1, height: 1, channels: 3 } }).webp().toBuffer()"

FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3100 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web-dist \
    NODE_OPTIONS=--max-old-space-size=768

RUN mkdir -p /data && chown node:node /data
COPY --from=build /prod/server/package.json ./package.json
COPY --from=build /prod/server/dist ./dist
COPY --from=build /prod/server/node_modules ./node_modules
COPY --from=build /workspace/apps/web/dist ./web-dist

USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3100/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]
