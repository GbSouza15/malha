# Servidor da comunidade do Malha (catálogo de Ações) em contêiner. Construa da raiz do repositório (o servidor usa pacotes do workspace):
#   docker build -f apps/server/Dockerfile -t malha-server .
# ou pelo deploy/docker-compose.yml. A imagem final tem só o Node e um arquivo (malha-server.mjs).

FROM node:24-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@malha/server..." \
 && pnpm --filter @malha/server build

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    MALHA_DATA_DIR=/data \
    MALHA_SERVER_HOST=0.0.0.0 \
    MALHA_SERVER_PORT=8787
WORKDIR /app
COPY --from=build /repo/apps/server/dist/malha-server.mjs ./malha-server.mjs
# /data guarda o banco e os backups: monte um volume aqui
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8787/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "/app/malha-server.mjs"]
CMD ["serve"]
