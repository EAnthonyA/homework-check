export const MARK_COLORS = ["geltona", "oranžinė", "žalia", "mėlyna", "raudona", "rožinė", "violetinė", "ruda", "pilka", "juoda"] as const;
export const UNMARKED = "nepažymėta";
export const WORD_MARKS = [...MARK_COLORS, UNMARKED] as const;

export type MarkColor = typeof MARK_COLORS[number];
export type WordMark = typeof WORD_MARKS[number];

export interface ColoringTask {
  sentence: string;
  legend: Array<{ color: MarkColor; label: string }>;
  marks: Array<WordMark | null>;
}

export function coloringWords(sentence: string) {
  return [...sentence.matchAll(/[\p{L}\p{M}\p{N}]+(?:[-’'][\p{L}\p{M}\p{N}]+)*/gu)];
}

export function formatColoringAnswer(sentence: string, marks: WordMark[]) {
  return coloringWords(sentence).map(([word], index) => `${word} = ${marks[index]}`).join(" | ");
}
