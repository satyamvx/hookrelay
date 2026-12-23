# syntax=docker/dockerfile:1
ARG NODE_VERSION=22-alpine

FROM node:${NODE_VERSION} AS base
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache openssl

# Dependency layer: copied separately so source edits do not reinstall modules.
FROM base AS deps
WORKDIR /app
COPY package*.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/mock-receiver/package.json apps/mock-receiver/
RUN npm ci

FROM deps AS builder
WORKDIR /app
COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm run db:generate && npm run build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps ./apps
USER node
EXPOSE 8080 9464 9099
CMD ["node", "apps/api/dist/main.js"]
