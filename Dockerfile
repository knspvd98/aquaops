FROM node:22-bookworm-slim AS dependencies
WORKDIR /opt/aquaops
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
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
RUN mkdir -p /var/lib/aquaops && chown -R node:node /var/lib/aquaops /opt/aquaops
USER node
EXPOSE 8787
VOLUME ["/var/lib/aquaops"]
CMD ["node", "index.js"]
