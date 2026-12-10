import { z } from "zod";
import { sanitizeFreeText } from "./sanitize";
import { coloringLegendIntro } from "./homework-checklist";
import { coloringWords, formatColoringAnswer, MARK_COLORS, WORD_MARKS } from "./coloring-task";
import type { HomeworkAssessmentEvidence } from "./ai";

type Check = HomeworkAssessmentEvidence["checks"][number];

const task = z.object({
  sentence: z.string().max(800),
  legend: z.array(z.object({ color: z.enum(MARK_COLORS), label: z.string().max(80) })).min(1).max(MARK_COLORS.length),
  marks: z.array(z.enum(WORD_MARKS).nullable()).min(1).max(100),
});

const marking = task.extend({
  marks: z.array(z.enum([...WORD_MARKS, "neaišku"])).min(1).max(100),
  review: z.array(z.number().int().positive()).max(100).default([]),
});

export function parseStoredColoring(value: unknown) {
  const parsed = task.safeParse(value);
  if (parsed.success && coloringWords(parsed.data.sentence).length === parsed.data.marks.length) return parsed.data;
}

export function readWordColoring(check: Check, value: unknown): Check {
  const parsed = marking.safeParse(value);
  const unreadable: Check = { ...check, verdict: "unverifiable", answerRead: "neįskaitoma", wordColoring: [] };
  if (!parsed.success) return unreadable;

  const { legend, marks, review } = parsed.data;
  const sentence = sanitizeFreeText(parsed.data.sentence, 800).normalize("NFC");
  if (!sentence || !check.questionRead.normalize("NFC").endsWith(sentence)) return unreadable;

  const legendEntries = new Map(legend.map(({ color, label }) => [color, sanitizeFreeText(label, 80).toLocaleLowerCase("lt")]));
  if (legendEntries.size !== legend.length || [...legendEntries.values()].some(label => !label)) return unreadable;

  const orderedLegend = [...legendEntries].sort(([left], [right]) => left.localeCompare(right, "lt"))
    .map(([color, label]) => ({ color, label }));
  const legendText = orderedLegend.map(({ color, label }) => `${color} – ${label}`).join(", ");
  const questionRead = `${check.questionRead}${coloringLegendIntro}${legendText}.`;
  if (questionRead.length >= 2_000) return unreadable;

  const words = coloringWords(sentence);
  if (!words.length || words.length > 100) return { ...unreadable, questionRead };
  const visibleMarks = words.map((_, index) => marks.length === words.length && marks[index] !== "neaišku" ? marks[index] : null);
  const coloring = { sentence, legend: orderedLegend, marks: visibleMarks };
  if (visibleMarks.some(mark => mark === null)) return { ...unreadable, questionRead, coloring };

  const answerRead = formatColoringAnswer(sentence, visibleMarks.filter(mark => mark !== null));
  const positions = new Set(review);
  const wordColoring = words.filter((_, index) => positions.has(index + 1)).map(([word]) => word);
  return { ...check, questionRead, answerRead: sanitizeFreeText(answerRead, 2_000), wordColoring, coloring };
}
