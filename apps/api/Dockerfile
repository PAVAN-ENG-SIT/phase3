FROM node:20-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY index.js ./
USER node
EXPOSE 9000 9002
CMD ["node", "index.js"]
