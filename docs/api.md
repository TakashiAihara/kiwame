# API と CLI の口

すべての入口は REST API。Web UI・登録 CLI・export は同じ API を叩く。スキーマは実装時に Zod で確定する。

## REST API (案)

ベース: `https://kiwame.takashiaihara.site/api/v1` (home-only NSG の内側)
認証: `Authorization: Bearer <KIWAME_API_TOKEN>` (UI はセッション or 同一トークン)

### ingest (登録側。CLI / import-outline が使う)

| メソッド | パス         | 用途                                                          |
| -------- | ------------ | ------------------------------------------------------------- |
| POST     | /digests     | 構造化ダイジェストを登録 (冪等。`docs/ingest-format.md` 参照) |
| GET      | /ingest-runs | 登録実行の履歴 (実行管理の布石)                               |

### 閲覧側 (Web UI が使う)

| メソッド | パス               | 用途                                                              |
| -------- | ------------------ | ----------------------------------------------------------------- |
| GET      | /digests           | ダイジェスト一覧。feed / 期間 / 未仕分け数でフィルタ              |
| GET      | /digests/:id       | ダイジェスト詳細 (topics + items + 各 triage 状態)                |
| GET      | /search?q=         | 全文検索 (話題の題・本文・タグ・タスク候補・Q&A と、見かけたもの) |
| GET      | /feeds             | 登録済み feed の一覧                                              |
| PATCH    | /topics/:id/triage | 仕分けの更新 `{interest, task_flag, comment, read}`               |
| PUT      | /topics/:id/tags   | タグの更新                                                        |

### 調べる側 (AI が使う)

| メソッド | パス                | 用途                                                                                                                                                                                                      |
| -------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET      | /coverage?from=&to= | 日と出典ごとに、調べたか・何件取れたか。出典は最初に調べた日から今日までが対象。複数日のダイジェストの件数は、期間の合計が各日に出る                                                                      |
| GET      | /page-requests      | ページが要るもの。`reason` は `asked` (ユーザーが頼んだ) か `recurring` (14 日のうち 3 日以上見かけたリポジトリ)。`via` と `published_on` は最後に見かけた記録のもので、記録が無ければ `via` は `unknown` |
| POST     | /page-requests      | `{url, title, status}`。`asked` で頼む、`declined` で不要と記録、空で取り消し                                                                                                                             |

ページは、`sources` にその URL を入れた話題を登録すると出来たことになり、一覧から消える。質問への回答とページの作成は定期処理が行う (`docs/worker.md`)。

### export / settings (skill 回収・統括セッション・CLI が使う)

| メソッド | パス                         | 用途                                                                                                   |
| -------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| GET      | /export/triage?since=<date>  | 仕分けデータの読み出し。関心度 (1〜5)・タスク化フラグ・コメントをそのまま返す (4 verdict に翻訳しない) |
| GET      | /export/digests?since=<date> | ダイジェスト内容の読み出し (統括セッション・深掘り用)                                                  |
| GET      | /settings                    | ユーザー設定の読み出し                                                                                 |
| PUT      | /settings                    | ユーザー設定の更新                                                                                     |

### suggestions (Phase 2〜)

| メソッド | パス                    | 用途                                                                                   |
| -------- | ----------------------- | -------------------------------------------------------------------------------------- |
| GET      | /topics/:id/suggestions | タスク候補・Question 候補の一覧                                                        |
| POST     | /topics/:id/suggestions | ユーザーの質問を足す `{title}`                                                         |
| GET      | /suggestions            | 全話題の候補。`kind` / `status` / `unanswered=1` で絞る。話題の本文と出典の URL を含む |
| POST     | /suggestions/:id/result | 結果を登録し戻す `{answer, status}`                                                    |

status: `candidate` = 出ただけ / `dispatched` = ユーザーが「やる」を選んだ / `done` = 終わった / `dismissed` = 消した

## 登録 CLI (案)

`kiwame` コマンド。`bun build --compile` で単一バイナリ配布。環境変数 `KIWAME_API_URL` / `KIWAME_API_TOKEN` を読む。

| コマンド                                                   | 用途                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `kiwame publish <file.json>`                               | ingest format の JSON を `POST /digests` に登録。publish pipeline の出力先               |
| `kiwame publish-md <doc.md>`                               | パイプラインの markdown を ingest に変換して登録。`次回の起点` を `cursor.<feed>` に書く |
| `kiwame export triage --since <date>`                      | 仕分けデータの export (skill 回収が使う)                                                 |
| `kiwame export digest --id <id>`                           | ダイジェスト内容の export                                                                |
| `kiwame export digests --since <date>`                     | ダイジェスト内容の一括 export                                                            |
| `kiwame settings get` / `kiwame settings set <key> <json>` | ユーザー設定の読み書き                                                                   |
| `kiwame page-requests`                                     | ページが要るものの一覧                                                                   |
| `kiwame decline-page <url> <title>`                        | ページは不要と記録する                                                                   |
| `kiwame coverage --from <日> --to <日> [--missing]`        | どの日のどの出典を調べたか。`--missing` でまだの分だけ                                   |
| `kiwame suggestions --unanswered`                          | 回答待ちの質問を、話題の本文と出典つきで出す                                             |
| `kiwame result <id> --answer <text>`                       | 回答を書き戻す                                                                           |
| `kiwame import-outline`                                    | 一度きりの移行ツール (docs/migration.md)。通常運用では使わない                           |

## publish pipeline 側の改修 (Phase 1 に含む)

- `ta.freshrss.feed-extract` 系の publish 手順を、Outline への文書作成から「ingest format JSON を作って `kiwame publish` を呼ぶ」に切り替える
- `ta.news.google-foryou-digest` も同じ口に乗せる (形式の正規化は ingest-format.md の対応表を参照)
- Outline への新規文書出力は切り替え後に止める。publish.py の Outline 向け markdown 生成は新規分には要らない
