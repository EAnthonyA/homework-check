import { sanitizeFreeText } from "./sanitize";
import type { HomeworkAssessmentEvidence } from "./ai";

export const MAX_BLANKS = 20;
export const MAX_BLANK_ANSWER = 120;

export function blankSegments(question: string) {
  const segments = question.split(/_{3,}/u);
  return segments.length > 1 && segments.length <= MAX_BLANKS + 1 ? segments : [];
}

// A comparison box can be transcribed as underscores, including in saved checklists.
function isComparison(question: string) {
  return (question.includes("<") && question.includes(">")) || /\d\s*_{3,}\s*[+−-]?\d/u.test(question);
}

export function hasSentenceBlanks(question: string, answers?: Array<string | null>) {
  return Boolean(answers?.length && !isComparison(question) && blankSegments(question).length === answers.length + 1);
}

function observedAnswer(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length <= MAX_BLANK_ANSWER);
}

export function parseBlankAnswers(value: unknown, question: string) {
  if (!Array.isArray(value) || !hasSentenceBlanks(question, value) || !value.every(observedAnswer)) return;

  return value.map(answer => {
    const text = answer && sanitizeFreeText(answer, MAX_BLANK_ANSWER);
    return text && !/^neįskaitoma$/iu.test(text) ? text : null;
  });
}

type Check = HomeworkAssessmentEvidence["checks"][number];

export function readFillBlanks(check: Check, value: unknown): Check {
  if (isComparison(check.questionRead)) return check;

  const blankAnswers = parseBlankAnswers(value, check.questionRead);
  if (!blankAnswers || blankAnswers.some(answer => answer === null)) {
    return { ...check, blankAnswers, verdict: "unverifiable", answerRead: "neįskaitoma" };
  }

  return { ...check, blankAnswers, answerRead: JSON.stringify(blankAnswers) };
}
