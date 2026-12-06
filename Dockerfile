FROM node:22-bookworm-slim AS dependencies
WORKDIR /opt/aquaops
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
RUN node -e "const db = new (require('better-sqlite3'))(':memory:'); db.prepare('SELECT 1').get(); db.close()"

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    AQUAOPS_HOST=0.0.0.0 \
    AQUAOPS_PORT=8787 \
    AQUAOPS_DB_PATH=/var/lib/aquaops/aquaops.db
WORKDIR /opt/aquaops
COPY --from=dependencies /opt/aquaops/node_modules ./node_modules
COPY server/package.json ./package.json
COPY server/*.js ./
COPY server/scripts ./scripts
COPY server/domains ./domains
COPY server/lib ./lib
COPY server/gis ./gis
COPY server/incidents ./incidents
RUN mkdir -p /var/lib/aquaops && chown -R node:node /var/lib/aquaops /opt/aquaops
USER node
EXPOSE 8787
VOLUME ["/var/lib/aquaops"]
CMD ["node", "index.js"]


FROM node:22-bookworm-slim AS client
WORKDIR /opt/aquaops
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html admin.html vite.config.mjs ./
COPY src/renderer ./src/renderer
COPY src/admin ./src/admin
COPY server/lib/regional.mjs ./server/lib/regional.mjs
COPY server/gis/topology.js ./server/gis/topology.js
RUN npm run build:dispatch

FROM runtime AS workspace
ENV AQUAOPS_WORKSPACE_HOST=0.0.0.0 \
    AQUAOPS_WORKSPACE_PORT=8790 \
    AQUAOPS_WORKSPACE_DIR=/var/lib/aquaops \
    AQUAOPS_DB_PATH=/var/lib/aquaops/dispatch.sqlite
COPY --from=client /opt/aquaops/dist-workspace /opt/dist-workspace
EXPOSE 8790
CMD ["node", "workspace.js"]

FROM runtime AS api
