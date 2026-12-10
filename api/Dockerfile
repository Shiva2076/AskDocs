FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production MODEL_DIR=/app/.models
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Bake the embedding model into the image: no download at runtime, and no
# dependency on Hugging Face being up when someone starts the app.
COPY src/embed.ts src/embed.ts
COPY scripts/fetch-model.ts scripts/fetch-model.ts
RUN node scripts/fetch-model.ts
COPY . .
USER node
EXPOSE 4000
CMD ["node", "src/server.ts"]
