FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
WORKDIR /desk
ENV NEXT_TELEMETRY_DISABLED=1
COPY LICENSE ./

FROM node AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY packaging/notices.mjs ./
RUN node notices.mjs > /notices.txt

FROM dependencies AS source
ENV FD_STANDALONE=1
COPY core.ts ./
COPY lab/policy.ts lab/
COPY replay/history.ts replay/import.ts replay/

FROM source AS demo-build
COPY app/ app/
COPY store.ts next.config.mjs tsconfig.json ./
COPY lab/scenarios.ts lab/
COPY replay/files.ts replay/
RUN npm run build && test -f .next/standalone/server.js

FROM source AS web-build
COPY apps/hosted/ apps/hosted/
COPY postgres/transaction.ts postgres/proposal.ts postgres/evidence.ts postgres/
RUN npm run build:hosted && test -f apps/hosted/.next/standalone/apps/hosted/server.js

FROM node AS runtime
ENV NODE_ENV=production HOSTNAME=0.0.0.0
COPY --from=dependencies /notices.txt ./
USER node

FROM runtime AS demo
COPY --from=demo-build /desk/.next/standalone/ ./
COPY --from=demo-build /desk/.next/static/ .next/static/
USER root
RUN mkdir /state && chown node:node /state
USER node
ENV PORT=3417 FD_DEMO_DIR=/state
CMD ["node", "server.js"]

FROM runtime AS web
COPY --from=web-build /desk/apps/hosted/.next/standalone/ ./
WORKDIR /desk/apps/hosted
COPY --from=web-build /desk/apps/hosted/.next/static/ .next/static/
COPY apps/hosted/server/settings.mjs server/
COPY apps/hosted/next.config.mjs packaging/web.mjs ./
ENV PORT=3418 FD_CONTAINER=1 FD_DATABASE=forecast FD_DATABASE_PORT=5432 FD_ORIGIN=http://127.0.0.1:3418
CMD ["node", "web.mjs"]

FROM dependencies AS operator
COPY postgres/migrate.ts postgres/
COPY postgres/migrations/ postgres/migrations/
COPY packaging/operator.mjs ./
USER node
ENTRYPOINT ["node", "operator.mjs"]
