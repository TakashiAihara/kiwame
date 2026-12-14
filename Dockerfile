FROM oven/bun:1.3.13

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY public ./public
COPY tsconfig.json ./

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/data/kiwame.db
VOLUME /data

EXPOSE 3000

CMD ["bun", "run", "src/index.ts"]
