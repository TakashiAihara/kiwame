# Outline からの移行と掃除

一度きりの移行手順。新規ダイジェストの登録経路 (CLI→API) が動いてから実行する。

## 対象

- ダイジェスト系 3 コレクションのみ:
  - 個人開発・技術の実践 `5e6fd328-937c-4899-b945-55944f953ddb` (181 文書)
  - X ナレッジ `cbfa2269-3906-407a-83be-17b27c747c4a` (94 文書)
  - Discover ダイジェスト `923bb3e4-6a64-48b5-9d2f-dc14dcec58fb` (43 文書)
- 親文書 計 318 本 + 「見かけたもの」の子文書
- 対象外 (Outline に残す): インシデント追跡、生活・お金、学び・振り返り、アイデア・計画、仕事の記録、人・関係、経歴・キャリア

## 手順

1. kiwame を oi1/Coolify にデプロイし、ingest API が動くことを確認
2. `OUTLINE_HOME_API_KEY` を kiwame の env に一時的に入れ、`kiwame import-outline` を実行
   - Outline API で 3 コレクションの文書を取得 (documents.list → documents.info で本文)
   - markdown を話題構造に parse して ingest API に登録
   - 「見かけたもの」の子文書は items として取り込む
   - 既存の `- [x]` チェックは対応する初期 triage に写す (チェック 3 行の verdict 対応は実装時に決める)
3. 検証
   - 文書数: 親 318 本が全件 import されていること
   - 話題数・items 数が Outline 側と一致すること (コレクションごとに数えて突き合わせ)
   - ランダムに数件、本文と出典が欠けていないことを目視
4. publish pipeline を CLI 登録に切り替え (skill / publish.py / google-foryou-digest)、Outline への新規出力を止める
5. skill の仕訳回収を kiwame の export API 読みに改修
6. 1 週間ほど新旧の出力が無いこと・回収が回ることを確認
7. Outline 上のダイジェスト系 3 コレクションの文書を削除 (documents.delete またはコレクションごと)
8. `OUTLINE_HOME_API_KEY` を kiwame の env から外す

## 注意

- 削除は取り消せない。手順 3 の検証を通るまで実行しない
- google-foryou-digest の文書はチェック形式が違うので、parse 時に形式ごとの分岐が要る (ingest-format.md の正規化を参照)
- 移行中に新しいダイジェストが Outline に出ないよう、手順 4 の切り替えを import の前か直後に行う (どちらでも、期間を空けない)
