FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir data && chown node data
COPY src ./src
ENV CHROMIUM_PATH=/usr/bin/chromium
USER node
CMD ["node", "src/bot.js"]
