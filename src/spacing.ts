// Hiragana, katakana, kanji. Full-width punctuation needs no space around it.
const NEXT_TO_JAPANESE = /[\p{sc=Hira}\p{sc=Kana}\p{sc=Han}ー]/u;
const HIRAGANA = /\p{sc=Hira}/u;
const RUN = /[\x20-\x7e]+/g;
const VERBATIM = /```[\s\S]*?```|`[^`]*`|https?:\/\/\S+/g;

// "contains a letter" or a version such as the 5.6 of "Opus 5.6"; a bare count
// ("約9,100個") stays attached to the word it counts.
function isWord(part: string): boolean {
  return /[A-Za-z]/.test(part) || /^\d+(\.\d+)+$/.test(part);
}

// Puts one space between an alphabetic word and the Japanese text beside it,
// leaving addresses and `code` as they are.
export function spaceWords(text: string): string {
  const kept: string[] = [];
  const spaced = text
    .replace(VERBATIM, (part) => `\`A${kept.push(part) - 1}\``)
    .replace(RUN, (run, at: number, whole: string) => {
      if (!/[A-Za-z]/.test(run)) return run;

      const parts = run.split(" ");
      const last = parts.at(-1) ?? "";
      const before = whole[at - 1] ?? "";
      const after = whole[at + run.length] ?? "";
      const lead =
        NEXT_TO_JAPANESE.test(before) && /^[\w(`"'@#$~/.-]/.test(run) && isWord(parts[0] ?? "");
      // One letter before katakana or kanji is one word with it: Tシャツ, C言語.
      const joined = /^[A-Za-z]$/.test(last) && !HIRAGANA.test(after);
      const tail =
        NEXT_TO_JAPANESE.test(after) && /[\w)`"'%+#]$/.test(run) && isWord(last) && !joined;
      return `${lead ? " " : ""}${run}${tail ? " " : ""}`;
    });
  return spaced.replace(/`A(\d+)`/g, (_, i) => kept[Number(i)] ?? "");
}
