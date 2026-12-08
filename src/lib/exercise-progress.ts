import { sanitizeFreeText } from "./sanitize";
import type { HomeworkAssessmentEvidence } from "./ai";

// Bound the stored transcript per model. Missing or truncated readings cannot confirm an answer.
export const MAX_EXERCISES = 100;
export const RETRY_BUDGET_MS = 60_000;

type Check = HomeworkAssessmentEvidence["checks"][number];
type Reading = Pick<HomeworkAssessmentEvidence, "model" | "checks" | "assignedParts" | "checksTruncated">;

export type ExerciseStatus = "correct" | "incorrect" | "conflicting" | "unreadable" | "unchecked" | "disputed";
export type ExerciseAction = "revise" | "clarify" | "photo" | "recheck";

export interface ExerciseResult {
  key: string;
  part: string;
  status: ExerciseStatus;
  action: ExerciseAction | null;
  hint: string;
  question: string;
  attempt: number;
  retry: "pending" | "inconclusive" | "resolved" | null;
}

function cleanReading(value: string) {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function exerciseKey(part: string) {
  if (!part || part.length >= 100 || /neįskaitom/iu.test(part)) return "";
  return part.normalize("NFKC").toLowerCase()
    .replace(/^\s*u(?=\d)/u, "")
    .replace(/\bgrammar\b|užduoties|užduotis|dalis|pratimas|pratimo/gu, "")
    .match(/[\p{L}\p{N}]+/gu)?.join("-") ?? "";
}

export function questionReading(value: string) {
  // Some readers count a trailing frequency scale instead of copying its squares.
  // Preserve the total and only convert bars with all filled squares on the left.
  return cleanReading(value)
    .replace(/\((■+)(□*)\)(?=\.?$)/u, (_, filled: string, empty: string) =>
      `(${filled.length}/${filled.length + empty.length} boxes)`)
    .replace(/^\d+\s*\(\d+\)\s*[.):]\s*/u, "").replace(/\.$/u, "");
}

export function asksForThreeIntegers(question: string) {
  return /\btris\b/iu.test(question) && /(?:ženkl|sveik|natūral)\p{L}*\s+skaičius/iu.test(question);
}

export function answerReading(value: string, question = "") {
  const answer = cleanReading(value).replace(/^(?:atsakymas|answer)\s*:\s*/iu, "");

  if (asksForThreeIntegers(question) && /^[+-]?\d+(?:(?:\s*[,;]\s*|\s+)[+-]?\d+){2}$/u.test(answer)) {
    return answer.split(/\s*[,;]\s*|\s+/u).join(" ");
  }

  return answer;
}

function unreadable(value: string) {
  return !value.trim() || /neįskaitom/iu.test(value) || value.length >= 2_000;
}

function classify(first: Check, second: Check): ExerciseStatus {
  if ([first.questionRead, second.questionRead].some(unreadable)) return "unreadable";
  if (questionReading(first.questionRead) !== questionReading(second.questionRead)) return "disputed";
  if ([first.answerRead, second.answerRead].some(unreadable)) return "unreadable";
  if (answerReading(first.answerRead, first.questionRead) !== answerReading(second.answerRead, second.questionRead)) return "conflicting";
  if (first.verdict !== second.verdict || first.verdict === "unverifiable") return "disputed";
  return first.verdict;
}

const actions: Record<ExerciseStatus, ExerciseAction | null> = {
  correct: null, incorrect: "revise", conflicting: "clarify", unreadable: "photo", disputed: "recheck", unchecked: "recheck",
};

function indexChecks(checks: Check[]) {
  const entries = new Map<string, Check | null>();
  for (const check of checks) {
    const key = exerciseKey(check.part);
    if (key) entries.set(key, entries.has(key) ? null : check);
  }
  return entries;
}

export function reconcileExercises(first: Reading, second?: Reading | null, hints: string[] = []): ExerciseResult[] {
  const left = indexChecks(first.checks);
  const right = indexChecks(second?.checks ?? []);
  const independent = first.model && second?.model && first.model !== second.model;
  const labels = new Map<string, string>();
  for (const part of [...(first.assignedParts ?? []), ...(second?.assignedParts ?? []),
    ...first.checks.map(check => check.part), ...(second?.checks ?? []).map(check => check.part)]) {
    const key = exerciseKey(part);
    if (key && !labels.has(key)) labels.set(key, part);
  }
  return [...labels].map(([key, part]) => {
    const a = left.get(key);
    const b = right.get(key);
    const status = independent && a && b ? classify(a, b) : "unchecked";
    const hint = status === "incorrect" ? hintFor(key, hints) : "";
    const question = a && b && !unreadable(a.questionRead) && questionReading(a.questionRead) === questionReading(b.questionRead)
      ? a.questionRead : "";
    const action = status === "unreadable" && question ? "clarify" : actions[status];
    return { key, part, status, action, question, hint, retry: null, attempt: 0 };
  });
}

function hintFor(key: string, hints: string[]) {
  for (const entry of hints) {
    const [part, hint] = entry.split(/\s+—\s+/u);
    if (hint && exerciseKey(part) === key) return hint;
  }
  return "Perskaityk sąlygą dar kartą ir palygink ją su savo atsakymu.";
}

export function sameInventory(first: Reading, second: Reading, results: ExerciseResult[]) {
  function covers(evidence: Reading) {
    if (evidence.checksTruncated) return false;
    const checkedKeys = evidence.checks.map(check => exerciseKey(check.part));
    if (checkedKeys.includes("") || new Set(checkedKeys).size !== checkedKeys.length) return false;
    const keys = evidence.assignedParts?.map(exerciseKey);
    return keys && keys.length > 0 && keys.length === results.length
      && new Set(keys).size === keys.length && results.every(result => keys.includes(result.key));
  }
  return Boolean(first.model && second.model && first.model !== second.model && covers(first) && covers(second));
}

// Only offer literal, parenthesized word alternatives in a question read identically by both models.
export function printedChoices(question: string) {
  const match = question.match(/\(([\p{L}’-]+(?:\s*\/\s*[\p{L}’-]+){1,4})\)/u);
  return match ? [...new Set(match[1].split(/\s*\/\s*/u))] : [];
}

export function progressLabel(parts: ExerciseResult[]) {
  return parts.some(part => part.status === "correct" || part.status === "incorrect")
    ? "Dalis darbo patikrinta" : "Reikia patikslinti";
}

export function nextExercise(results: ExerciseResult[]) {
  const pending = results.find(item => item.retry === "pending");
  if (pending) return pending;
  const inProgress = results.find(item => item.attempt > 0 && item.action);
  if (inProgress) return inProgress;

  for (const action of ["revise", "clarify", "photo", "recheck"]) {
    const next = results.find(item => item.action === action);
    if (next) return next;
  }
  return undefined;
}

export function parseInventory(value: unknown, checks: unknown): string[] | undefined {
  if (!Array.isArray(checks) || checks.length > MAX_EXERCISES || !Array.isArray(value)
    || value.length > MAX_EXERCISES || !value.every(part => typeof part === "string" && exerciseKey(part))) return undefined;
  return value.map(part => sanitizeFreeText(part, 100));
}

