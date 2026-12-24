# 質問への回答とページの作成 (worker)

足した質問と「ページにする」で頼んだものを、人の操作なしで片付ける定期処理。

```mermaid
sequenceDiagram
    participant T as systemd timer (10 分おき)
    participant W as src/worker.ts
    participant K as kiwame API
    participant P as page-text
    participant A as AI (--ask のコマンド)
    T->>W: 起動
    W->>K: 回答待ちの質問を読む
    W->>P: 出典の本文を取る
    W->>A: 指示文 + 読者 + 話題 + 本文
    A-->>W: 答え
    W->>K: 答えを書き戻す
    W->>K: ページが要るものを読む (1 回 6 件まで)
    W->>P: 本文を取る
    W->>A: 指示文 + 読者 + 本文
    A-->>W: ページ
    W->>K: 登録する
```

## 動き

- 質問が先、ページは後。同時に走るのは 3 件まで
- 答えとページの材料は、話題と出典の本文だけ。AI には道具を渡さず、web 検索もさせない
- 答えを書く直前に待ちの一覧を読み直す。その間に消した質問・取り消した依頼には何も書かない
- 本文を読めないものはページにせず、「不要」と記録して「記事」の一覧に残す。対象は 401 / 403 / 404 / 410 / 451 と、描画しても本文が無いページと、AI が記事ではない (ログイン画面など) と答えたもの。画面のボタンは「ページにする」に戻る
- X のポストは描画せずに読めないものとして扱う
- 失敗した分は待ちのまま残り、次の回でやり直す。1 件の失敗で他は止まらない

## 設定

| もの                    | 置き場所                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| 指示文                  | `prompts/answer.md` / `prompts/page.md`                                                                   |
| 読者の説明 (環境と関心) | `--reader` で渡すファイル。個人の情報なので repo に入れない                                               |
| AI の呼び出し           | `--ask` で渡すコマンド。引数にモデル名、標準入力に指示、標準出力に答え。Devin 用は `scripts/ask-devin.sh` |
| 定期実行                | `systemd/kiwame-worker.service` / `systemd/kiwame-worker.timer`                                           |

手で 1 回動かす:

```sh
export KIWAME_API_URL=http://localhost:3000
bun src/worker.ts --ask scripts/ask-devin.sh --model swe-2-flash-max --reader reader.md
```

終了コードは 0 = 全部片付いた / 1 = 失敗が残っている / 2 = 使い方の誤り。

## 入れ方

前提: `devin` にログイン済みで、`devin-role-home` / `page-text` / `inf-run` / `bun` / Chrome がある。Infisical に `KIWAME_API_TOKEN` と `KIWAME_KUMA_PUSH_URL` (Uptime Kuma の push 監視の URL) がある。

```sh
ghq get TakashiAihara/kiwame
mkdir -p ~/.config/kiwame ~/.config/systemd/user
echo "PATH=$PATH" > ~/.config/kiwame/worker.env
echo "KIWAME_API_URL=https://kiwame.takashiaihara.site" >> ~/.config/kiwame/worker.env
${EDITOR:-vi} ~/.config/kiwame/reader.md
ln -sf ~/.ghq/github.com/TakashiAihara/kiwame/systemd/kiwame-worker.service ~/.config/systemd/user/
ln -sf ~/.ghq/github.com/TakashiAihara/kiwame/systemd/kiwame-worker.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now kiwame-worker.timer
```

コードは毎回 clone を `git pull` してから動くので、merge すれば次の回から変わる。unit を変えたときだけ `daemon-reload` が要る。

## 止め方

```sh
systemctl --user disable --now kiwame-worker.timer
```

止めると、新しい質問は「回答待ち」、頼んだページは「ページ待ち」のまま残る。監視も一時停止しないと 1 時間後に通知が来る。

## 失敗に気づく

- 1 件も失敗しなかった回だけ、最後に Uptime Kuma へ知らせを送る。1 時間届かなければ通知が来る。失敗し続ける 1 件・AI の停止・API の停止・処理が起動しないことは、どれもここで分かる
- 1 回の実行は 45 分で打ち切る。AI の 1 回は 10 分、本文の取得は 3 分
- 理由は `journalctl --user -u kiwame-worker.service` に 1 件 1 行で出る
