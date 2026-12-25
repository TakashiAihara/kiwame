# データモデル案

SQLite (bun:sqlite)。実装時に確定するが、境界になる構造はここで押さえる。

## テーブル

### documents — ダイジェスト 1 件

| カラム                    | 型        | 備考                                                                               |
| ------------------------- | --------- | ---------------------------------------------------------------------------------- |
| id                        | TEXT PK   | ingest が振る id (再登録は upsert で冪等に)                                        |
| feed                      | TEXT      | x-osusume / hatebu-tech / google-news / discover / github-trending / google-foryou |
| title                     | TEXT      | 文書タイトル                                                                       |
| period_label              | TEXT      | 期間の表示名 (例: 2026-12-08 〜 2026-12-14)                                        |
| period_start / period_end | TEXT      | ISO date                                                                           |
| source                    | TEXT      | `cli` / `outline-import`                                                           |
| fetched                   | TEXT NULL | JSON。出典ごとの取得件数。`coverage` が読む                                        |
| outline_doc_id            | TEXT NULL | 移行元の Outline 文書 id (追跡用、移行後も残してよい)                              |
| generated_at              | TEXT      | 生成日時                                                                           |
| created_at                | TEXT      | 登録日時                                                                           |

### topics — 話題

| カラム      | 型                  | 備考                                                              |
| ----------- | ------------------- | ----------------------------------------------------------------- |
| id          | INTEGER PK          |                                                                   |
| document_id | TEXT FK → documents |                                                                   |
| topic_key   | TEXT                | 文書内での安定キー (slug または連番)。再登録時の対応付けに使う    |
| heading     | TEXT                | 話題の見出し                                                      |
| category    | TEXT                | 対応検討 / 導入検討 / 新しい知識 (「見かけたもの」は items 側)    |
| summary     | TEXT                | 概要                                                              |
| body_md     | TEXT                | 詳細 markdown                                                     |
| page        | TEXT NULL           | JSON。`Page` 型 (`src/page.ts`)。これがある話題は body_md が NULL |
| position    | INTEGER             | 文書内の並び順                                                    |

### items — 「見かけたもの」側の全件

| カラム      | 型                  | 備考                                                       |
| ----------- | ------------------- | ---------------------------------------------------------- |
| id          | INTEGER PK          |                                                            |
| document_id | TEXT FK → documents |                                                            |
| name        | TEXT                | 名前                                                       |
| url         | TEXT                |                                                            |
| description | TEXT                | ひとこと                                                   |
| kind        | TEXT                | article / repo / tool / term。古い形は post / other もある |
| section     | TEXT NULL           | 古い形だけが持つ区分                                       |
| via         | TEXT NULL           | JSON。見つけた場所の配列。NULL なら文書の feed から決まる  |
| entry       | TEXT NULL           | JSON。種類ごとの型 (`src/seen.ts`)。古い形は NULL          |
| position    | INTEGER             |                                                            |

### page_requests — ページにしてほしいもの

| カラム      | 型      | 備考                                                                                       |
| ----------- | ------- | ------------------------------------------------------------------------------------------ |
| link        | TEXT PK | URL を 1 つの綴りに寄せたもの (`linkKey`)                                                  |
| url / title | TEXT    |                                                                                            |
| status      | TEXT    | `asked` = ユーザーが頼んだ / `declined` = 調べて不要とした・取り消した・本文を読めなかった |
| updated_at  | TEXT    |                                                                                            |

「ページができた」は持たない。`topic_sources` に同じ URL があるかで毎回決める。

### triage — 仕分け (話題ごと)

| カラム     | 型                     | 備考                        |
| ---------- | ---------------------- | --------------------------- |
| topic_id   | INTEGER PK/FK → topics |                             |
| interest   | INTEGER NULL           | 関心度 1〜5。NULL = 未評価  |
| task_flag  | INTEGER                | タスクにする (評価とは独立) |
| comment    | TEXT                   | ユーザーのコメント          |
| read_at    | TEXT NULL              | 既読日時                    |
| updated_at | TEXT                   |                             |

### topic_tags — タグ (話題ごと、複数可)

| カラム   | 型                  | 備考                         |
| -------- | ------------------- | ---------------------------- |
| topic_id | INTEGER FK → topics |                              |
| tag      | TEXT                | PK は (topic_id, tag) の複合 |

### suggestions — 候補と結果 (Phase 2〜)

| カラム                  | 型                  | 備考                                              |
| ----------------------- | ------------------- | ------------------------------------------------- |
| id                      | INTEGER PK          |                                                   |
| topic_id                | INTEGER FK → topics |                                                   |
| kind                    | TEXT                | `task` / `question`                               |
| title                   | TEXT                | タスク候補の題、または Question 文                |
| answer                  | TEXT NULL           | Question の Answer (未調査は NULL)                |
| status                  | TEXT                | `candidate` / `dispatched` / `done` / `dismissed` |
| payload                 | TEXT                | JSON。根拠・出典・補足                            |
| created_at / updated_at | TEXT                |                                                   |

### settings — ユーザー設定

| カラム | 型      | 備考 |
| ------ | ------- | ---- |
| key    | TEXT PK |      |
| value  | TEXT    | JSON |

嗜好・除外条件・抽出基準のヒントなど。API から読み書きし、CLI・統括セッション・還流処理が参照する。

### ingest_runs — 登録実行の記録 (実行管理の布石)

| カラム      | 型         | 備考                     |
| ----------- | ---------- | ------------------------ |
| id          | INTEGER PK |                          |
| source      | TEXT       | `cli` / `outline-import` |
| document_id | TEXT       |                          |
| status      | TEXT       | ok / error               |
| detail      | TEXT       | JSON。件数・警告など     |
| created_at  | TEXT       |                          |

## 設計メモ

- triage は topic と 1:1 (topic_id が PK)。評価は interest の数値 1 つで、「良い / 要らない」はその両端として扱う。verdict の 4 区分は持たない
- AI が付ける 5 要素のスコアは `page.scores` に持つ。ユーザーの関心度 (triage.interest) とは別の軸
- suggestions は kind でタスク候補と Question を区別し、Question/Answer は 1 行の組で持つ (answer が NULL = 未調査)
- 移行で引き継ぐ既存チェック状態は、Outline の `- [x]` を対応する verdict に写して初期 triage にする (未チェックは NULL のまま)
