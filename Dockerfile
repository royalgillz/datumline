# Datumline production image: the API server serving the built client.
# Build:  docker build -t datumline .
# Run:    see DEPLOY.md (a session secret and a /data volume are required).

FROM node:24.24.0-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:app

FROM node:24.24.0-alpine
WORKDIR /app
ENV NODE_ENV=production \
    DL_HOST=0.0.0.0 \
    DL_PORT=3101 \
    DL_DATA_PATH=/data/data.json
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY scripts ./scripts
COPY src ./src
COPY --from=build /app/dist-web ./dist-web
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3101
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:3101/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/main.js"]
