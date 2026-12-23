import { expect, test } from "bun:test";
import { spaceWords } from "../src/spacing.ts";

test.each([
  ["skills.shで約9,100個の偽スキル", "skills.sh で約9,100個の偽スキル"],
  ["Claude Opus 5.6とSonnet 5.6が登場", "Claude Opus 5.6 と Sonnet 5.6 が登場"],
  ["10年物SNSをAIで1年で作り直した", "10年物 SNS を AI で1年で作り直した"],
  ["ブラウザ内で動く30MBのASRモデル", "ブラウザ内で動く 30MB の ASR モデル"],
  ["VCS「jujutsu（jj）」、GitHub、Bun。", "VCS「jujutsu（jj）」、GitHub、Bun。"],
  ["画面(UI)と`bun run`を使う", "画面 (UI) と `bun run` を使う"],
  ["約10 GB、SNS 10個", "約10 GB、SNS 10個"],
  ["コストを約25%削減、2段階", "コストを約25%削減、2段階"],
  ["Claude Codeのスキルを9か月で30本", "Claude Code のスキルを9か月で30本"],
  ["Tシャツ、C言語、X線", "Tシャツ、C言語、X線"],
  ["Xで話題のGo言語", "X で話題の Go 言語"],
  [
    "https://ja.example.org/wiki/日本語Linuxを見る",
    "https://ja.example.org/wiki/日本語Linuxを見る",
  ],
  ["次は`grep 日本語foo`と`ls`を使う", "次は `grep 日本語foo` と `ls` を使う"],
])("%s", (input, expected) => {
  expect(spaceWords(input)).toBe(expected);
  expect(spaceWords(expected)).toBe(expected);
});
