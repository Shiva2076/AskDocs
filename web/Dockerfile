FROM node:24-slim AS build
WORKDIR /app
# Next.js fixes this address at build time, so a host where the API has another
# name has to pass it as a build argument.
ARG API_URL=http://api:4000
ENV NEXT_TELEMETRY_DISABLED=1 API_URL=$API_URL
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
