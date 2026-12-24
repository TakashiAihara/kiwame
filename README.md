# kiwame

FreshRSS の週次・日次抽出が作るダイジェストを、閲覧・仕分け・深掘りするための専用 Web UI + API + CLI。

- 正本 (SSOT): このアプリの SQLite。Outline への文書出力は移行期のみで、移行後はダイジェスト系 3 コレクションを削除する
- 状態: Phase 1 実装済み (ingest API + 登録 CLI + import-outline + Web UI)
- vault の計画ノート (決定の記録): `feed-digest-ui.md` — 最新は vault PR #2198 (merge 後に main へ)
- タスク管理: kaneo `kiwame` project

## ドキュメント

- `docs/plan.md` — 目的・要件・決定事項・Phase 計画・未決事項
- `docs/architecture.md` — 構成・データフロー・認証・デプロイ
- `docs/data-model.md` — SQLite スキーマ案
- `docs/api.md` — REST API と登録 CLI の口
- `docs/ingest-format.md` — ダイジェスト登録 JSON の形式案
- `docs/migration.md` — Outline からの移行と掃除の手順
- `docs/worker.md` — 質問への回答とページの作成 (定期処理) の動き・入れ方・止め方

## スタック

Bun + TypeScript / Hono (API) / htmx (Web UI) / bun:sqlite (DB) / 登録 CLI (同一 repo) / oi1 Coolify

## 開発

```sh
mise install        # bun 1.3.13
bun install
bun run check       # typecheck + lint + fmt + test
bun run dev         # http://localhost:3000
```

## 環境変数

| 変数                                       | 用途                                                       |
| ------------------------------------------ | ---------------------------------------------------------- |
| `PORT`                                     | listen port (default 3000)                                 |
| `DATABASE_PATH`                            | SQLite path (default `data/kiwame.db`)                     |
| `KIWAME_API_TOKEN`                         | API/UI の共有トークン。未設定なら認証なし                  |
| `KIWAME_API_URL`                           | CLI が叩く API の URL (default `http://localhost:3000`)    |
| `OUTLINE_API_URL`                          | import-outline が使う Outline API (default は自前 Outline) |
| `OUTLINE_API_KEY` / `OUTLINE_HOME_API_KEY` | import-outline 用の Outline API キー                       |

## CLI

```sh
kiwame publish digest.json          # ingest format JSON を登録
kiwame publish-md doc.md --feed <feed> --title "<題>" [--seen seen.md]  # パイプライン markdown から登録 (cursor.<feed> も更新)
kiwame export triage --since 2026-12-01
kiwame export digest --id <id>
kiwame coverage --from 2026-12-01 --to 2026-12-22 --missing  # まだ調べていない日と出典
kiwame page-requests                 # ページが要るもの
kiwame suggestions --unanswered      # 答えを待っている質問
kiwame result <id> --answer "<答え>"
kiwame settings get / set <key> <json>
kiwame import-outline --dry-run      # 移行計画の確認 (投稿しない)
kiwame import-outline                # Outline → kiwame へ一括登録
```

`bun run build:cli` で `kiwame` 単一バイナリをビルドできる。

## Docker

```sh
docker build -t kiwame .
docker run -p 3000:3000 -v kiwame-data:/data kiwame
```
