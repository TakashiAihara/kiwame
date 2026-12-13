# kiwame

FreshRSS の週次・日次抽出が作るダイジェストを、閲覧・仕分け・深掘りするための専用 Web UI + API + CLI。

- 正本 (SSOT): このアプリの SQLite。Outline への文書出力は移行期のみで、移行後はダイジェスト系 3 コレクションを削除する
- 状態: 計画確定 (2026-12-13)。Phase 1 未実装
- vault の計画ノート (決定の記録): `feed-digest-ui.md` — 最新は vault PR #2198 (merge 後に main へ)
- タスク管理: kaneo `kiwame` project

## ドキュメント

- `docs/plan.md` — 目的・要件・決定事項・Phase 計画・未決事項
- `docs/architecture.md` — 構成・データフロー・認証・デプロイ
- `docs/data-model.md` — SQLite スキーマ案
- `docs/api.md` — REST API と登録 CLI の口
- `docs/ingest-format.md` — ダイジェスト登録 JSON の形式案
- `docs/migration.md` — Outline からの移行と掃除の手順

## スタック (予定)

Bun + TypeScript / Hono (API) / htmx (Web UI、後で SPA 置き換え可) / bun:sqlite (DB) / 登録 CLI (同一 repo) / oi1 Coolify
