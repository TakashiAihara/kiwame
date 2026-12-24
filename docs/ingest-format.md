# ダイジェスト登録フォーマット (ingest format) 案

`POST /api/v1/digests` と `kiwame publish` が受け取る JSON。publish pipeline がこの形式を出す。スキーマは実装時に Zod で確定する。

## 形式

````json
{
  "feed": "daily-picks",
  "title": "今日の記事 (2026-12-22)",
  "period": { "label": "2026-12-22", "start": "2026-12-22", "end": "2026-12-22" },
  "topics": [
    {
      "topic_key": "https://example.com/post",
      "page": {
        "category": "導入検討",
        "model": "swe-2-flash-max",
        "heading": "何が起きたか、何かが分かる題",
        "tags": ["claude-code", "vulnerability"],
        "scores": {
          "urgency": 16,
          "importance": 18,
          "relevance": 19,
          "learning": 8,
          "improvement": 11
        },
        "summary": ["概要の 1 行目。", "概要の 2 行目。"],
        "why": ["読者の環境のどこに当たるか。"],
        "next": ["次にすること。画面では 対応方針 / 試し方 / 自分との関係 と出る。"],
        "detail": "- 数字・仕組み・条件。\n\n```http\nDPoP: eyJ0eXAiOi...\n```",
        "caution": ["気になる点。導入検討だけにある欄。"],
        "tasks": ["着手できる作業"],
        "questions": [{ "question": "次に抱く疑問", "answer": "簡単な答え" }],
        "sources": [
          {
            "via": ["hatebu"],
            "title": "記事の題",
            "url": "https://example.com/post",
            "published_on": "2026-12-21"
          }
        ]
      }
    }
  ],
  "seen": {
    "articles": [
      {
        "via": ["x"],
        "title": "記事か投稿の題",
        "url": "https://example.com/post",
        "about": "中身をひとことで",
        "published_on": "2026-12-21"
      }
    ],
    "repos": [
      {
        "via": ["hatebu"],
        "name": "owner/name",
        "about": "何をするものか",
        "language": "Rust",
        "stars": 1200
      }
    ],
    "tools": [
      {
        "via": ["hatebu"],
        "name": "ツール名",
        "about": "何をするものか",
        "url": "https://tool.example.com",
        "seen_in": ["https://example.com/post"]
      }
    ],
    "terms": [
      {
        "via": ["hatebu"],
        "name": "用語",
        "about": "どういう意味か",
        "seen_in": ["https://example.com/post"]
      }
    ]
  },
  "fetched": [{ "via": "x", "count": 42 }]
}
````

- `page` の型の正本は `src/page.ts` の `pageSchema`。欄の不足、知らない欄、改行、100 文字を超える行 (`detail` は別、下) は 400 で拒否し、どの欄かを返す
- `page` の `tags` は書いた側 (AI) のタグ。英小文字と数字をハイフンでつなぐ。ユーザーのタグは `PUT /topics/:id/tags` で別に持ち、再登録しても消えない
- 英字を含む語と日本語の間の半角スペースは、登録のときに kiwame が入れる (`skills.shで` → `skills.sh で`)。数字だけの所 (`約9,100個`) と `sources` の題は変えない
- `model` はページを書いたモデルの名前
- `sources[].via` は見つけた場所 (出典)。`hatebu` / `x` / `qiita` / `zenn` / `google-news` / `discover` / `github-trending`。増やすときは `src/via.ts` に表示名を足す。同じ記事が複数の場所に出たら全部書く
- `sources[].published_on` は記事の公開日 (YYYY-MM-DD)。話題の公開日は、その中で一番古い日
- `seen` は「見かけたもの」。話題にしたものも、しなかったものも全部入れる。種類ごとに型も画面も違い、型の正本は `src/seen.ts`。省いてよいのは `published_on` / `language` / `stars` / ツールの `url` / リポジトリの `seen_in`。`seen_in` に話題の元の記事と同じ URL があると、話題の「出てきたもの」に並ぶ
- 話題の `sources` に同じ URL があれば、「見かけたもの」の行からその話題が開ける。印は送らない。GitHub は、リポジトリの中のファイル (`tree` / `blob`) へのリンクなら `owner/name` が同じものとみなす。リリースや issue は別のもの
- `seen_in` は、話題の `sources` の URL と同じ文字列で書く
- 再登録で `seen` を省くと前の分が残る (`fetched` と同じ)。消すときは空の `seen` (`{}`) を送る
- `fetched` は、その期間に出典ごとに何件取れたか。`period` の `start` と `end` が要る。省いて再登録すると前の値が残る。取れて 0 件だった出典は 0 と書き、取得に失敗した出典は書かない。`kiwame coverage` が、書かれていない日と出典を「まだ」と出す
- `scores` は各 0〜20 の整数で、5 つの合計が総合 (100 点満点)。`urgency` 緊急度 (放っておくといつ困るか) / `importance` 重要度 (影響や効果の大きさ) / `relevance` 関連度 (読者が使っている物に当たるか) / `learning` 学び (長く使える知識か) / `improvement` 改善 (作業の進め方が良くなるか)。総合は送らない。kiwame が足し、一覧の既定の並びに使う。`urgency` が 12 以上 (今週から今月の間に困る) の話題は、総合に関わらず先頭に並ぶ
- `tasks` と `questions` は suggestions に写し、選んだか・答えたかの状態をそこで持つ。`answer` を省いた質問は「回答待ち」になる
- 100 文字の上限は空白を数えない。`questions[].answer` は 200 文字まで。`sources[].title` に上限は無い
- `detail` (画面の「くわしく」) だけは markdown の本文で、コード・表・リストを書ける。4,000 文字まで。見出し (引用やリストの中、文のすぐ下の `---` も含む) と空文字は拒否する。無ければ欄ごと省く
- `detail` は送られたまま保存する。英字の語の前後の空白は表示のときに文章だけへ入れ、コードは変えない。画像はリンクとして出す
- 古い形 (`items` と、`heading` / `category` / `summary` / `body_md` / `sources` を topic に直接書く) も受ける。`publish-md` と `import-outline` が使っている

## フィールドの決まり

- `feed`: 取り込み元の識別子。`x-osusume` / `hatebu-tech` / `google-news` / `discover` / `github-trending` / `google-foryou`
- `topics[].category`: `対応検討` / `導入検討` / `新しい知識` の 3 値 (現行の文書構造に対応)
- `topics[].topic_key`: 文書内で一意な安定キー。再登録 (upsert) 時の対応付けに使う。slug か連番
- `topics` は必須。再登録で外した話題は、ユーザーが触っていなければ消える
- 知らない欄は 400 で拒否する (過去形式の話題と `period` の中だけは、黙って捨てる)。`period` の日付は YYYY-MM-DD
- **仕分け状態 (チェック・verdict) はこの形式に含めない**。triage はユーザーが UI で付けるもので、ダイジェストの内容とは別の軸
- `sources` / `items` の `kind`: `post` / `article` / `repo` / `tool` / `other` 程度に正規化する

## 冪等性

- `POST /digests` は `(feed, period, title)` または明示の `digest_id` で upsert する。同じダイジェストを再登録しても topics/items が二重にならないよう、`topic_key` / item の自然キーで対応付ける
- 登録は 1 つの transaction。失敗したら何も残らない
- triage などユーザーが付けたデータを消さないこと。再登録時は topics/items の内容だけを更新し、triage / tags / suggestions は保持する。suggestions は新しい内容に入れ替える。選んだもの、後から答えが入ったもの、ユーザーの質問は残す

## google-foryou-digest の正規化 (未決事項の具体化)

- あちらはチェックが 2 行で「見出しごと削除」も使う別フォーマット。publish 側で ingest format に写すとき、削除で要らないとされた話題は topics に含めない (現行運用どおり「消す = 抽出対象から外す」)
- 残った話題は `category` を `新しい知識` 等に寄せて登録する。詳細な写像は実装時に決める
