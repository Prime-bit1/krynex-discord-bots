FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .
# data/ holds state + the setup-bot hand-off; mount a volume to persist it.
RUN mkdir -p /app/data
VOLUME ["/app/data"]

CMD ["node", "scripts/all-in-one.mjs"]
