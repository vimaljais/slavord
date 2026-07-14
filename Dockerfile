FROM node:22.17.1-bookworm-slim

ENV NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev \
    && npm cache clean --force

COPY --chown=node:node src ./src
COPY --chown=node:node tsconfig.json ./tsconfig.json

RUN mkdir -p /app/.runtime && chown node:node /app/.runtime

USER node
CMD ["npm", "run", "bot"]