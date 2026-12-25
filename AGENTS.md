# AGENTS.md

エージェント向けの最小ルール。

## 完了の定義

- `bun run check` が exit 0 (typecheck + oxlint + oxfmt --check + bun test)。これ以外は「完了」と言わない
- lefthook が commit 時に format / lint / gitleaks (staged)、push 時に `bun run check` を回す。`--no-verify` で回避しない

## 構成

- Bun + TypeScript / Hono / htmx / bun:sqlite
- `src/index.ts` が Web UI + API のサーバ、`src/cli.ts` が `kiwame` CLI (`bun run cli` または `bun run build:cli` で単一バイナリ)
- `src/worker.ts` が質問への回答とページの作成の定期処理 (`docs/worker.md`)。依存を入れない clone で動くので、`node_modules` のパッケージを import しない
- `bun run check` が唯一の検証コマンド。lint/format/test を個別に回す必要はない

## Docker / デプロイ

- `Dockerfile` は `bun build --compile` で単一バイナリを作る multi-stage。実行時に `src/` は要らない
- CI (`.github/workflows/ci.yml`) が main への push で `ghcr.io/<owner>/kiwame` にイメージを push する。oci-compose の `apps/kiwame/docker-compose.yml` がそれを pull して Coolify がデプロイする
