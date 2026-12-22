# The console in a container. Build from this folder:  docker buildx build --platform linux/amd64 -t cloud-console:1.1.0 .
ARG NODE_IMAGE=node:22-bookworm-slim
# Behind a proxy that re-signs HTTPS, give its certificate as a build secret (it does not end up in the image):
#   docker buildx build --secret id=ca,src=<CA_FILE> ...

# better-sqlite3 ships a ready-made binary inside its package, so no install scripts are needed; running
# them would only try to compile it again (and need Python and a compiler).

# 1. Compile everything.
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY server/package.json server/
COPY sim/package.json sim/
COPY web/package.json web/
RUN --mount=type=secret,id=ca \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
  npm ci --ignore-scripts --no-audit --no-fund
COPY server server
COPY sim sim
COPY web web
RUN npm run build

# 2. Only the libraries the server needs while running.
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY server/package.json server/
COPY sim/package.json sim/
COPY web/package.json web/
RUN --mount=type=secret,id=ca \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
  npm ci --ignore-scripts --no-audit --no-fund --omit=dev --workspace=server \
  && rm -rf node_modules/@console \
  && mkdir -p server/node_modules

# Only for the demo (compose.demo.yaml): the Proxmox simulator. Not part of the real image.
FROM ${NODE_IMAGE} AS sim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules/ws node_modules/ws
COPY --from=build /app/sim/package.json sim/
COPY --from=build /app/sim/dist sim/dist
USER 10001:10001
CMD ["node", "sim/dist/cli.js", "--token-file", "/tmp/token"]

# 3. The real image (the last stage, so it is what a plain build produces).
FROM ${NODE_IMAGE} AS final
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/server/node_modules server/node_modules
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
COPY scripts/healthcheck.mjs scripts/
# The data folder belongs to the unprivileged user the program runs as.
RUN mkdir /data && chown 10001:10001 /data && chmod 700 /data
USER 10001:10001
VOLUME /data
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "scripts/healthcheck.mjs"]
CMD ["node", "server/dist/main.js"]
