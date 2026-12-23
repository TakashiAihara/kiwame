# ダイジェスト登録フォーマット (ingest format) 案

`POST /api/v1/digests` と `kiwame publish` が受け取る JSON。publish pipeline がこの形式を出す。スキーマは実装時に Zod で確定する。

## 形式

```json
{
  "feed": "x-osusume",
  "period": {
    "label": "2026-12-08 〜 2026-12-14",
    "start": "2026-12-08",
    "end": "2026-12-14"
  },
  "title": "X おすすめ 抽出 (2026-12-14 時点の 42 件)",
  "generated_at": "2026-12-14T09:00:00+09:00",
  "topics": [
    {
      "topic_key": "hermes-agent-delegate",
      "heading": "hermes-agent でタスクを委譲する",
      "category": "導入検討",
      "summary": "概要の 1〜2 文",
      "body_md": "詳細の markdown (見出し・箇条書き・出典リンクを含む)",
      "sources": [{ "title": "投稿タイトル", "url": "https://...", "kind": "post" }],
      "suggestions": [
        { "kind": "task", "title": "着手できる作業" },
        { "kind": "question", "title": "読んだ人が次に抱く疑問", "answer": "簡単な答え" }
      ]
    }
  ],
  "items": [
    {
      "name": "ツール名",
      "url": "https://...",
      "description": "一言説明",
      "kind": "tool"
    }
  ]
}
```

## フィールドの決まり

- `feed`: 取り込み元の識別子。`x-osusume` / `hatebu-tech` / `google-news` / `discover` / `github-trending` / `google-foryou`
- `topics[].category`: `対応検討` / `導入検討` / `新しい知識` の 3 値 (現行の文書構造に対応)
- `topics[].topic_key`: 文書内で一意な安定キー。再登録 (upsert) 時の対応付けに使う。slug か連番
- `topics[].suggestions`: タスク候補と Q&A。記事をまとめた側が書く。`answer` を省いた question は「回答待ち」になる
- `topics` と `items` は別物。topics は「話題」(仕分け・評価の対象)、items は「見かけたもの」側の全件リスト (検索対象)
- **仕分け状態 (チェック・verdict) はこの形式に含めない**。triage はユーザーが UI で付けるもので、ダイジェストの内容とは別の軸
- `sources` / `items` の `kind`: `post` / `article` / `repo` / `tool` / `other` 程度に正規化する

## 冪等性

- `POST /digests` は `(feed, period, title)` または明示の `digest_id` で upsert する。同じダイジェストを再登録しても topics/items が二重にならないよう、`topic_key` / item の自然キーで対応付ける
- 実装は「delete + insert」でも「差分 upsert」でもよいが、triage などユーザーが付けたデータを消さないこと。再登録時は topics/items の内容だけを更新し、triage / tags / suggestions は保持する。suggestions は `kind` と `title` が同じものを飛ばし、新しいものだけ足す

## google-foryou-digest の正規化 (未決事項の具体化)

- あちらはチェックが 2 行で「見出しごと削除」も使う別フォーマット。publish 側で ingest format に写すとき、削除で要らないとされた話題は topics に含めない (現行運用どおり「消す = 抽出対象から外す」)
- 残った話題は `category` を `新しい知識` 等に寄せて登録する。詳細な写像は実装時に決める
