FROM node:22-bookworm-slim AS dependencies
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app/server
ENV NODE_ENV=production SPICIFY_PUBLIC=1 AUTO_SCAN=false
ENV SPICIFY_PUBLIC_MUSIC=/app/public-music SPICIFY_PUBLIC_DATA=/app/public-data
COPY --from=dependencies /app/server/node_modules ./node_modules
COPY server/src ./src
COPY dist /app/dist
COPY public-music /app/public-music
RUN mkdir /app/public-data && chown node:node /app/public-data
USER node
CMD ["node", "src/server.js"]
