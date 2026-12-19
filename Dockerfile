FROM node:24.22.3-bookworm-slim AS builder
WORKDIR /srv/rupeetrace
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
COPY packages/domain/package.json packages/domain/
COPY packages/application/package.json packages/application/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && CI=true pnpm prune --prod

FROM node:24.22.3-bookworm-slim AS runtime
WORKDIR /srv/rupeetrace
ENV NODE_ENV=production
ENV WEB_DIST=/srv/rupeetrace/apps/web/dist
ENV HOST=0.0.0.0
COPY --from=builder --chown=node:node /srv/rupeetrace /srv/rupeetrace
USER node
CMD ["node","apps/api/dist/server.js"]
