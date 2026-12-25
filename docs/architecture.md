# アーキテクチャ

## 全体像

```mermaid
flowchart LR
    subgraph app["kiwame (oi1 / Coolify)"]
        API["Bun + Hono<br/>REST API"] --> DB[("SQLite<br/>bun:sqlite + 永続 volume<br/>SSOT")]
        WEB["Web UI<br/>htmx (ユーザーの閲覧・仕分け)"] --> API
        CLI["登録 CLI<br/>(AI/agent 用)"] --> API
    end
    PUB["publish pipeline<br/>(skill / publish.py /<br/>google-foryou-digest)"] --> CLI
    IMP["import-outline<br/>(一度きりの移行ツール)"] --> API
    W["worker<br/>(d1 の定期処理。質問への回答とページの作成)"] --> API
    OA["Outline API<br/>(過去分の移行のみ)"] -.-> IMP

    skill["feed-extract skill<br/>(d1 で実行)"] -.->|"仕訳データの読み出し<br/>(export API)"| API
    orch["統括セッション<br/>(別途・後回し)"] -.->|"仕分けデータ・候補を読み<br/>役割別 session を起動"| API
```

## コンポーネント

- API: Bun + Hono の REST API。全データの入口。詳細は `docs/api.md`
- Web UI: htmx のサーバーレンダリング。API を叩くだけの view 層なので、後で SPA に置き換え可能
- CLI: 登録 CLI。publish pipeline と agent session が使う。`bun build --compile` で単一バイナリ配布を想定
- DB: SQLite (bun:sqlite)。永続 volume に置く。スキーマ案は `docs/data-model.md`
- LLM: アプリからは呼ばない。スコア・タグ・タスク候補・Q&A は、登録する側の AI が `Page` に書いて送る。足した質問への答えと頼んだページは、アプリの外で動く worker (`docs/worker.md`) が AI に書かせて API に戻す
- favicon: サーバが Google の取得口から中継する。渡るのは記事のサイトのホスト名だけ
- import-outline: Outline → kiwame の一度きりの移行ツール。通常運用では使わない

## データフロー

### 新規ダイジェスト (定常)

1. 抽出 skill (d1 で実行) がフィードを読み、ダイジェスト内容を生成
2. publish 側が ingest format の JSON を作り、登録 CLI 経由で `POST /api/v1/digests` に登録
3. API が SQLite に書き込む。これが正本
4. ユーザーは Web UI で一覧・検索・仕分け (関心度 ★1〜5、タスク化、コメント、既読)
5. skill の仕訳回収 (次回実行の手順 2) が export API から関心度・タスク化フラグ・コメントを読み、基準 md と kaneo に反映

### 過去分の移行 (一度きり)

1. import-outline が Outline API でダイジェスト系 3 コレクションの文書を取得
2. markdown を話題構造に parse し、ingest API に登録 (既存のチェック状態は初期 triage として引き継ぐ)
3. 件数・内容を検証後、Outline 上のダイジェスト系文書を削除

## 認証

- UI は home-only NSG の内側なので外部に出ない。アプリ側の認証は最小限 (共有トークン程度) で始める
- API / CLI は共有トークンをヘッダで渡す方式を想定 (`Authorization: Bearer <token>`)。トークンは環境変数で注入
- 移行用の `OUTLINE_HOME_API_KEY` は import-outline が使うだけで、移行完了後は kiwame の env から外す

## デプロイ

- oi1 の Coolify でアプリを立てる (`ta.oci.add-app` の流れ)
- ドメインは `kiwame.takashiaihara.site` を想定 (home-only NSG の内側)
- Bun のコンテナで動かし、SQLite は永続 volume に置く
- secrets は Infisical home/prod 経由。アプリが必要とするのは API トークン程度

## 境界

- kiwame が扱うのは抽出済みダイジェストで、未加工の投稿や記事本文ではない。skill が既に成人向けの語で除外し、記事も要約済みのものだけが登録される
- 記事の本文を読むのは、アプリの外の定期処理 (`docs/worker.md`) だけ。本文は保存せず、AI が書いた答えとページだけを登録する
