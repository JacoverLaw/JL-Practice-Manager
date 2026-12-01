# Build stage
FROM node:22-alpine AS build
WORKDIR /app
# corepack installs the pnpm version named in package.json (packageManager)
COPY package.json pnpm-lock.yaml ./
RUN corepack enable
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# Runtime stage: only the built server and the migrations it applies on start
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 JLPM_MIGRATIONS_DIR=/app/migrations
COPY --from=build /app/.output ./.output
COPY --from=build /app/server/db/migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
