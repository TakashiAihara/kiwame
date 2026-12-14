# syntax=docker/dockerfile:1

# Build stage: bundle the server into a single binary so the runtime image
# carries no readable TypeScript source (the GHCR package is public).
FROM oven/bun:1.3.13 AS build
WORKDIR /app

COPY package.json bun.lock ./
# --ignore-scripts: the prepare hook (lefthook install) needs git, which the
# base image does not have; lifecycle scripts have no place in an image build.
RUN bun install --frozen-lockfile --ignore-scripts

COPY src ./src
COPY public ./public
COPY tsconfig.json ./

RUN bun build src/index.ts --compile --outfile kiwame

FROM oven/bun:1.3.13
WORKDIR /app

COPY --from=build /app/kiwame ./kiwame

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/data/kiwame.db
VOLUME /data

EXPOSE 3000

CMD ["./kiwame"]
