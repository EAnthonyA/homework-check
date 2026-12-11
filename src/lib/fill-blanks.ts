import { sanitizeFreeText } from "./sanitize";
import type { HomeworkAssessmentEvidence } from "./ai";

export const MAX_BLANKS = 20;
export const MAX_BLANK_ANSWER = 120;

export function blankSegments(question: string) {
  const segments = question.split(/_{3,}/u);
  return segments.length > 1 && segments.length <= MAX_BLANKS + 1 ? segments : [];
}

function observedAnswer(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length <= MAX_BLANK_ANSWER);
}

export function parseBlankAnswers(value: unknown, question: string) {
  if (!Array.isArray(value) || value.length !== blankSegments(question).length - 1 || !value.every(observedAnswer)) return;

  return value.map(answer => {
    const text = answer && sanitizeFreeText(answer, MAX_BLANK_ANSWER);
    return text && !/^neįskaitoma$/iu.test(text) ? text : null;
  });
}

type Check = HomeworkAssessmentEvidence["checks"][number];

export function readFillBlanks(check: Check, value: unknown): Check {
  const blankAnswers = parseBlankAnswers(value, check.questionRead);
  if (!blankAnswers || blankAnswers.some(answer => answer === null)) {
    return { ...check, blankAnswers, verdict: "unverifiable", answerRead: "neįskaitoma" };
  }

  return { ...check, blankAnswers, answerRead: JSON.stringify(blankAnswers) };
}
