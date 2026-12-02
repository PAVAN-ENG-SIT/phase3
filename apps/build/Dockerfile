FROM node:20-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

WORKDIR /home/app
COPY package*.json ./
RUN npm ci --omit=dev
COPY main.sh script.js ./
RUN chmod +x main.sh && chown -R node:node /home/app

USER node
ENTRYPOINT ["/home/app/main.sh"]
