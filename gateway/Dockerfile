FROM node:24-alpine
WORKDIR /app
COPY gateway/package*.json ./gateway/
RUN npm ci --prefix gateway --omit=dev --ignore-scripts --no-audit --no-fund
COPY gateway/server.mjs ./gateway/
COPY src/mcp/schema.js src/mcp/tools.json src/mcp/permissions.js ./src/mcp/
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production PORT=8766 OPENFY_GATEWAY_STATE_FILE=/data/gateway.json
EXPOSE 8766
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:8766/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node","gateway/server.mjs"]
