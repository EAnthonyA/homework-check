import type { HomeworkAssessmentEvidence } from "./ai";
import { exerciseKey, MAX_EXERCISES, questionReading, reconcileExercises, sameInventory, type ExerciseResult } from "./exercise-progress";
import { sanitizeFreeText } from "./sanitize";

export const MAX_TEXT_CHECKS = 10;
export const MAX_EXERCISE_QUESTION = 2_000;
export const MAX_EXERCISE_ANSWER = 500;

export type ChecklistStatus = "correct" | "incorrect" | "needs_input" | "error";
export type TextVerdict = "correct" | "incorrect" | "needs_input";

export interface ChecklistExercise {
  id: string;
  name: string;
  page: number | null;
  required: boolean;
  status: ChecklistStatus;
  question: string;
  questionConfirmed: boolean;
  questionCorrection: string | null;
  proposedQuestion?: string;
  answer: string;
  hint: string;
  checkedBy: "photos" | "text" | null;
  removalRequested?: boolean;
}

export type CheckedPart = Pick<ChecklistExercise, "id" | "name" | "status" | "hint">;

export interface HomeworkChecklist {
  version: number;
  scope: "unconfirmed" | "photos" | "child";
  exercises: ChecklistExercise[];
}

export interface ChecklistView extends HomeworkChecklist {
  checking: string[];
  assignmentChanged: boolean;
}

export interface TextCheckInput {
  id: string;
  question: string;
  answer: string;
  originalQuestion?: string;
}

export interface TextCheckResult {
  status: TextVerdict;
  hint: string;
  similarity?: number;
}

function cleanLabel(value: string) {
  return sanitizeFreeText(value, 99).replace(/[–—]/gu, "-");
}

export function exerciseIdentity(label: string) {
  const name = cleanLabel(label);
  const pageFirst = name.match(/^(?:p(?:sl)?\.?|page|puslapis)\s*(\d+)\b\s*[,.:–—-]?\s*(.*)$/iu);
  const pageLast = name.match(/^(.*?)\s*[,;]?\s+(?:\(\s*)?(?:p(?:sl)?\.?|page|puslapis)\s*(\d+)\)?$/iu);
  const page = pageFirst ? Number(pageFirst[1]) : pageLast ? Number(pageLast[2]) : null;
  const part = pageFirst ? pageFirst[2] : pageLast ? pageLast[1] : name;
  const key = exerciseKey(part.replace(/(\d)\s*\(?([a-z])\)?[.)]?$/iu, "$1 $2"));

  return { id: page === null ? key : ["p", page, key].filter(Boolean).join("-"), name, page };
}

function newExercise(label: string, required = false): ChecklistExercise {
  return {
    ...exerciseIdentity(label),
    required,
    status: "needs_input",
    question: "",
    questionConfirmed: false,
    questionCorrection: null,
    answer: "",
    hint: "",
    checkedBy: null,
  };
}

function numbersInRange(start: number, end: number) {
  if (end < start || end - start >= MAX_EXERCISES) return [];
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function schoolReferences(text: string) {
  const pages = [...text.matchAll(/\b(?:p(?:sl)?\.?|page|puslapis|puslapiai)\s*(\d+)(?:\s*[-–—]\s*(\d+))?\b/giu)]
    .flatMap(([, start, end]) => numbersInRange(Number(start), Number(end ?? start)).map(page => `p. ${page}`));
  const numbered = [...text.matchAll(/\bU\s*(\d+)(?:\s*[-–—]\s*U?\s*(\d+))?\b/giu)]
    .flatMap(([, start, end]) => numbersInRange(Number(start), Number(end ?? start)).map(number => `U${number}`));

  return [...pages, ...numbered];
}

function normalizeReading(reading: HomeworkAssessmentEvidence) {
  const normalize = (label: string) => exerciseIdentity(label).id;

  return {
    ...reading,
    assignedParts: reading.assignedParts?.map(normalize),
    checks: reading.checks.map(check => ({ ...check, part: normalize(check.part) })),
  };
}

function readableQuestion(value: string) {
  return Boolean(value && !/neįskaitom/iu.test(value) && value.length < MAX_EXERCISE_QUESTION);
}

function splitSubpart(id: string, question: string) {
  const identity = id.match(/^((?:p-\d+-)?\d+)-([a-z])$/u);
  if (!identity || !readableQuestion(question)) return null;

  const marker = question.match(new RegExp(`(?:^|\\s)\\(?${identity[2]}\\)\\s+`, "iu"));
  if (!marker || marker.index === undefined) return null;

  const prefix = question.slice(0, marker.index).trim();
  const suffix = question.slice(marker.index).trim();
  const body = suffix.slice(marker[0].trim().length).trim().replace(/[.;]$/u, "");
  if (!body || /\s\(?[a-z]\)\s/iu.test(body)) return null;

  return { family: identity[1], prefix, suffix, body };
}

export function isNumericSubpartFragment(id: string, question: string) {
  const subpart = splitSubpart(id, question);
  return Boolean(subpart && !subpart.prefix && /^[+-]?\d+(?:[,.]\d+)?$/u.test(subpart.body));
}

type SubpartReading = NonNullable<ReturnType<typeof splitSubpart>>;

function subpartReadings(evidence: HomeworkAssessmentEvidence) {
  const readings = new Map<string, SubpartReading | null>();
  for (const check of evidence.checks) {
    const { id } = exerciseIdentity(check.part);
    readings.set(id, readings.has(id) ? null : splitSubpart(id, check.questionRead));
  }

  return readings;
}

function sharedLeadIn(
  exerciseId: string,
  target: SubpartReading,
  fragment: ReturnType<typeof subpartReadings>,
  instruction: ReturnType<typeof subpartReadings>,
) {
  // The other reader must repeat the same instruction for this sibling and the target.
  // Only then can that sibling's longer printed lead-in supply the missing context.
  const candidates = new Set<string>();
  for (const [id, sibling] of fragment) {
    if (id === exerciseId || sibling?.family !== target.family) continue;

    const matchingSibling = instruction.get(id);
    if (matchingSibling?.body !== sibling.body || matchingSibling.prefix !== target.prefix) continue;
    if (sibling.prefix !== target.prefix && !sibling.prefix.endsWith(` ${target.prefix}`)) continue;

    candidates.add(sibling.prefix);
  }

  return candidates.size === 1 ? [...candidates][0] : "";
}

function recoverSharedQuestion(exercise: ChecklistExercise, fragment: ReturnType<typeof subpartReadings>, instruction: ReturnType<typeof subpartReadings>) {
  const short = fragment.get(exercise.id);
  const longer = instruction.get(exercise.id);
  if (!short || short.prefix || !longer?.prefix || short.body !== longer.body) return "";

  const current = questionReading(exercise.question);
  if (current !== questionReading(short.suffix) && current !== questionReading(`${longer.prefix} ${longer.suffix}`)) return "";

  const leadIn = sharedLeadIn(exercise.id, longer, fragment, instruction);
  const question = `${leadIn} ${short.suffix}`;
  return leadIn && readableQuestion(question) && questionReading(question) !== current ? question : "";
}

export function withSharedQuestionContext(
  checklist: HomeworkChecklist,
  first: HomeworkAssessmentEvidence | null,
  second: HomeworkAssessmentEvidence | null,
): HomeworkChecklist {
  if (!first?.model || !second?.model || first.model === second.model) return checklist;
  const left = subpartReadings(first);
  const right = subpartReadings(second);
  const exercises = checklist.exercises.map(exercise => {
    if (exercise.status === "correct" || exercise.questionCorrection) return exercise;

    const question = recoverSharedQuestion(exercise, left, right) || recoverSharedQuestion(exercise, right, left);
    if (!question) return exercise;

    return {
      ...exercise,
      question,
      // Only one model read the additional context. Let the child verify the prefilled text.
      questionConfirmed: false,
      hint: exercise.proposedQuestion ? "" : exercise.hint,
    };
  });

  return { ...checklist, exercises };
}

function matchingExercise(id: string, exercises: ChecklistExercise[]) {
  const exact = exercises.find(exercise => exercise.id === id);
  if (exact) return exact;

  // A school note may omit a page. Map its reference only to a unique match.
  const matches = exercises.filter(exercise => exercise.id.replace(/^p-\d+-/u, "") === id);
  return matches.length === 1 ? matches[0] : undefined;
}

function numberedSubparts(id: string, exercises: ChecklistExercise[]) {
  if (!/^\d+$/u.test(id)) return [];

  return exercises.filter(exercise => exercise.id.replace(/^p-\d+-/u, "").startsWith(id + "-"));
}

function includeSchoolReferences(exercises: ChecklistExercise[], requiredLabels: string[]) {
  for (const label of requiredLabels) {
    const required = newExercise(label, true);
    if (!required.id) continue;

    const match = matchingExercise(required.id, exercises);
    if (match) {
      match.required = true;
      continue;
    }

    const subparts = numberedSubparts(required.id, exercises);
    if (subparts.length) {
      subparts.forEach(exercise => { exercise.required = true; });
      continue;
    }

    // A page is a placeholder until the checklist includes exercises on it.
    if (required.page !== null && required.id === `p-${required.page}`) {
      const onPage = exercises.filter(exercise => exercise.page === required.page);
      if (onPage.length) continue;
    }

    exercises.push(required);
  }
}

function listedParts(reading: HomeworkAssessmentEvidence | null) {
  return [...(reading?.assignedParts ?? []), ...(reading?.checks.map(check => check.part) ?? [])];
}

function photoExercise(label: string, results: Map<string, ExerciseResult>, readings: HomeworkAssessmentEvidence[]) {
  const exercise = newExercise(label);
  const result = results.get(exercise.id);
  const readingsForPart = readings.flatMap(reading =>
    reading.checks.filter(check => exerciseIdentity(check.part).id === exercise.id));

  exercise.question = result?.question || readingsForPart.find(check => readableQuestion(check.questionRead))?.questionRead || "";
  if (isNumericSubpartFragment(exercise.id, exercise.question)) return exercise;

  exercise.questionConfirmed = Boolean(result?.question);
  exercise.hint = result?.hint ?? "";

  if (result?.status === "correct" || result?.status === "incorrect") {
    exercise.status = result.status;
    exercise.checkedBy = "photos";
  } else if (readings.length === 1 && readingsForPart.length) {
    exercise.status = "error";
  }

  return exercise;
}

export function buildPhotoChecklist(
  schoolText: string,
  first: HomeworkAssessmentEvidence | null,
  second: HomeworkAssessmentEvidence | null,
): HomeworkChecklist {
  const readings = [first, second].filter(reading => reading !== null);
  const [left, right] = readings.map(normalizeReading);
  const results = left ? reconcileExercises(left, right) : [];
  const byId = new Map(results.map(result => [result.key, result]));
  const labels = [...listedParts(first), ...listedParts(second)];
  const exercises = [...new Map(labels.flatMap(label => {
    const exercise = photoExercise(label, byId, readings);
    return exercise.id ? [[exercise.id, exercise] as const] : [];
  })).values()];
  const expected = schoolReferences(schoolText);
  const schoolReported = readings.flatMap(reading => reading.schoolParts ?? []);
  includeSchoolReferences(exercises, [...expected, ...schoolReported.filter(label =>
    readings.length === 2 && readings.every(reading =>
      reading.schoolParts?.some(part => exerciseIdentity(part).id === exerciseIdentity(label).id)))]);
  const completeInventory = Boolean(left && right && exercises.length === results.length
    && exercises.length <= MAX_EXERCISES && sameInventory(left, right, results));
  if (completeInventory) exercises.forEach(exercise => { exercise.required = true; });

  return withSharedQuestionContext({ version: 0, scope: completeInventory ? "photos" : "unconfirmed", exercises }, first, second);
}

export function checklistComplete(checklist: HomeworkChecklist) {
  return checklist.scope !== "unconfirmed" && checklist.exercises.length > 0
    && checklist.exercises.every(exercise => exercise.status === "correct" && !exercise.removalRequested);
}

export function editChecklist(checklist: HomeworkChecklist, added: string[], removed: string[], confirm: boolean) {
  const remaining = checklist.exercises.map(exercise => removed.includes(exercise.id)
    ? { ...exercise, removalRequested: true } : exercise);
  const additions = added.map(label => newExercise(label, true));

  if (new Set(removed).size !== removed.length || removed.some(id =>
    !checklist.exercises.some(exercise => exercise.id === id && !exercise.removalRequested))) return null;

  const exercises = [...remaining, ...additions];
  if ((added.length || confirm) && exercises.length > MAX_EXERCISES) return null;
  if (exercises.some(exercise => !exercise.id)) return null;
  if (new Set(exercises.map(exercise => exercise.id)).size !== exercises.length) return null;
  if (confirm && !exercises.length) return null;

  return {
    ...checklist,
    scope: confirm ? "child" as const : checklist.scope,
    exercises,
  };
}

export function mergePhotoChecklist(previous: HomeworkChecklist, next: HomeworkChecklist): HomeworkChecklist {
  const incoming = new Map(next.exercises.map(exercise => [exercise.id, exercise]));
  const exercises = previous.exercises.map(exercise => {
    const updated = incoming.get(exercise.id);
    incoming.delete(exercise.id);
    if (!updated) return exercise;

    return { ...updated, required: exercise.required || updated.required, removalRequested: exercise.removalRequested };
  });
  return { ...next, scope: previous.scope, exercises: [...exercises, ...incoming.values()] };
}
