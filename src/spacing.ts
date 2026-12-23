// Hiragana, katakana, kanji. Full-width punctuation needs no space around it.
const JAPANESE = "\\p{sc=Hira}\\p{sc=Kana}\\p{sc=Han}ー";
const RUN = /[\x20-\x7e]+/g;
const NEXT_TO_JAPANESE = new RegExp(`[${JAPANESE}]`, "u");

// "contains a letter" or a version such as the 5.6 of "Opus 5.6"; a bare count
// ("約9,100個") stays attached to the word it counts.
const isWord = (token: string): boolean => /[A-Za-z]/.test(token) || /^\d+(\.\d+)+$/.test(token);

// Puts one space between an alphabetic word and the Japanese text beside it.
export function spaceWords(text: string): string {
  return text.replace(RUN, (run, at: number) => {
    if (!/[A-Za-z]/.test(run)) return run;

    const tokens = run.trim().split(" ");
    const before = text[at - 1] ?? "";
    const after = text[at + run.length] ?? "";
    const lead =
      NEXT_TO_JAPANESE.test(before) && /^[\w(`"'@#$~/.-]/.test(run) && isWord(tokens[0] ?? "");
    const tail =
      NEXT_TO_JAPANESE.test(after) && /[\w)`"'%+#]$/.test(run) && isWord(tokens.at(-1) ?? "");
    return `${lead ? " " : ""}${run}${tail ? " " : ""}`;
  });
}
