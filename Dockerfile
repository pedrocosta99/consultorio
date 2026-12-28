# Imagem única: a API (Hono) servindo também o web compilado.
# Local:  docker compose --profile app up --build   (sobe também o Postgres; ver compose.yaml)
# Nuvem: a mesma imagem no Cloud Run (versão de teste: docs/TESTE-ONLINE.md).
#
# SIGILO: publique só em 127.0.0.1. O banco é o Postgres de DATABASE_URL; em /dados ficam só
# as cópias feitas antes de importar. Nada disso vai para a imagem.

# Só para montar: a imagem completa já traz python3, make e g++.
FROM node:24-bookworm AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

# Dependências (better-sqlite3, usado só para importar o banco antigo, compila nativo: precisa de python3, make e g++).
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

# Web e API compilados, e só as dependências que a API usa rodando.
FROM deps AS build
COPY . .
RUN pnpm --filter @consultorio/web build \
 && pnpm --filter @consultorio/api empacotar \
 && pnpm --filter @consultorio/api deploy --legacy --prod /saida

FROM node:24-bookworm-slim AS final
WORKDIR /app/apps/api
ENV NODE_ENV=production \
    CONSULTORIO_CONTAINER=1 \
    HOST=0.0.0.0 \
    PORT=8080 \
    CONSULTORIO_DADOS=/dados \
    CONSULTORIO_WEB=/app/apps/web/dist
COPY --from=build /saida/node_modules ./node_modules
COPY --from=build /app/apps/api/package.json ./
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/api/drizzle ./drizzle
COPY --from=build /app/apps/web/dist /app/apps/web/dist
RUN mkdir -p /dados && chown node:node /dados
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Convites, na mesma imagem: node dist/api/convidar.js <e-mail> [papel | --teste]
CMD ["node", "dist/api/index.js"]
