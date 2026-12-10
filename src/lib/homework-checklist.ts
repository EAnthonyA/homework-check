import type { HomeworkAssessmentEvidence } from "./ai";
import { exerciseKey, MAX_EXERCISES, questionReading, reconcileExercises, sameInventory, type ExerciseResult } from "./exercise-progress";
import { sanitizeFreeText } from "./sanitize";
import type { ColoringTask } from "./coloring-task";

export const MAX_TEXT_CHECKS = 10;
export const MAX_EXERCISE_QUESTION = 2_000;
export const MAX_EXERCISE_ANSWER = 500;
export const coloringLegendIntro = " Spalvų reikšmės – ";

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
  wordColoring?: true;
  coloring?: ColoringTask;
}

export type CheckedPart = Pick<ChecklistExercise, "id" | "name" | "status" | "hint">;

export interface HomeworkChecklist {
  version: number;
  scope: "unconfirmed" | "photos" | "child";
  exercises: ChecklistExercise[];
  numberedLayout?: true;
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

// Explicit exercise lists on one page, in either order used in school notes.
function numberedPage(text: string) {
  const page = String.raw`\b(?:p(?:sl)?\.?|page|puslapis)\s*(\d+)\b`;
  const numbers = String.raw`\d+(?:(?:\s*[,–—-]\s*|\s+ir\s+)\d+)*`;
  const pages = [...text.matchAll(new RegExp(page, "giu"))];
  if (pages.length !== 1) return null;

  const pageNumber = Number(pages[0][1]);
  const references = schoolReferences(text);
  if (references.length !== 1 || references[0] !== `p. ${pageNumber}`) return null;

  const before = text.match(new RegExp(`\\b(${numbers})\\s+(?:užduoči\\p{L}*|užduot\\p{L}*|pratim\\p{L}*)\\s+${page}`, "iu"));
  const after = text.match(new RegExp(`${page}\\s*,\\s*(?:užduotys\\s+|pratimai\\s+)?(${numbers})(?![\\p{L}\\d]|\\.\\s*\\d|\\s*[,–—-]\\s*\\d)`, "iu"));
  const listed = before?.[1] ?? after?.[2];
  if (!listed) return null;

  const groups = listed.split(/\s*,\s*|\s+ir\s+/iu).map(entry => {
    const [start, end] = entry.split(/\s*[-–—]\s*/u).map(Number);
    return numbersInRange(start, end ?? start);
  });
  const requested = groups.flat();
  if (groups.some(group => !group.length) || requested.length > MAX_EXERCISES) return null;

  return { page: pageNumber, numbers: [...new Set(requested)] };
}

type NumberedPage = NonNullable<ReturnType<typeof numberedPage>>;

function numberedPart(label: string, page: number) {
  const identity = exerciseIdentity(label);
  if (identity.page !== null && identity.page !== page) return null;

  const key = identity.id.replace(/^p-\d+-?/u, "");
  const match = key.match(/^(\d+)(?:-(.+))?$/u);
  if (!match) return null;

  const number = Number(match[1]);
  const rawSuffix = match[2] ?? "";
  const sentence = rawSuffix.match(/^(?:užd-)?(\d+)-sakinys$/u);
  const suffix = rawSuffix === "užd" ? "" : sentence?.[1] ?? rawSuffix;
  const child = /^(?:\d+|[a-z])$/u.test(suffix) ? suffix : "";
  const root = `p. ${page}, ${number}`;
  const separator = /^\d+$/u.test(child) ? "." : "";

  return { number, suffix, child, root, label: child ? root + separator + child : root };
}

function numberedPageRows(scope: NumberedPage, labels: string[], coloringParts: string[] = []) {
  const parts = labels.map(label => numberedPart(label, scope.page)).filter(part => part !== null);
  const coloringExercises = new Set(coloringParts.flatMap(label => {
    const part = numberedPart(label, scope.page);
    return part && /^\d+$/u.test(part.child) ? [part.number] : [];
  }));

  return scope.numbers.flatMap(number => {
    const family = parts.filter(part => part.number === number);
    if (coloringExercises.has(number)) return orderedChildren(family.filter(part => /^\d+$/u.test(part.child)));

    // A whole exercise and its fragments cannot both be required. Keep the whole
    // when the readers disagree about the split. Fragment verdicts cannot grade it.
    if (!family.length || family.some(part => !part.child)) return [`p. ${scope.page}, ${number}`];

    return orderedChildren(family);
  });
}

function orderedChildren(parts: Array<{ label: string }>) {
  return [...new Set(parts.map(part => part.label))].sort((a, b) => a.localeCompare(b, "lt", { numeric: true }));
}

function scopeReading(reading: HomeworkAssessmentEvidence, scope: NumberedPage, rows: Set<string>) {
  const assignedParts = reading.assignedParts?.map(label => canonicalNumberedPart(label, scope, rows));
  const checks = reading.checks.map(check => ({ check, part: canonicalNumberedPart(check.part, scope, rows) }));
  const partialFamilies = new Set(checks.filter(({ part }) => !part)
    .map(({ check }) => numberedPart(check.part, scope.page)?.root));
  return {
    ...reading,
    assignedParts: assignedParts?.every(Boolean) ? assignedParts : undefined,
    checks: checks.filter(({ part }) => part).map(({ check, part }) => ({
      ...check,
      part,
      verdict: partialFamilies.has(part) ? "unverifiable" as const : check.verdict,
    })),
  };
}

function canonicalNumberedPart(label: string, scope: NumberedPage, rows: Set<string>) {
  const part = numberedPart(label, scope.page);
  return part && part.suffix === part.child && rows.has(part.label) ? part.label : "";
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
  const status = result?.status;
  const readingsForPart = readings.flatMap(reading =>
    reading.checks.filter(check => exerciseIdentity(check.part).id === exercise.id));

  exercise.question = result?.question || readingsForPart.find(check => readableQuestion(check.questionRead))?.questionRead || "";
  if (isNumericSubpartFragment(exercise.id, exercise.question)) return exercise;

  exercise.questionConfirmed = Boolean(result?.question);
  exercise.hint = result?.hint ?? "";

  if (status === "correct" || status === "incorrect") {
    exercise.status = status;
    exercise.checkedBy = "photos";
  } else if (readings.length === 1 && readingsForPart.length) {
    exercise.status = "error";
  }

  return withColoringFeedback(exercise, readingsForPart, status, readings);
}

function withColoringFeedback(
  exercise: ChecklistExercise,
  checks: HomeworkAssessmentEvidence["checks"],
  status: ExerciseResult["status"] | undefined,
  readings: HomeworkAssessmentEvidence[],
): ChecklistExercise {
  if (!checks.some(check => check.wordColoring)) return exercise;

  return {
    ...exercise,
    wordColoring: true,
    questionConfirmed: exercise.questionConfirmed && exercise.question.includes(coloringLegendIntro),
    hint: coloringHint(checks, status) || exercise.hint,
    coloring: exercise.questionConfirmed ? agreedColoring(checks, readings) : undefined,
  };
}

function agreedColoring(checks: HomeworkAssessmentEvidence["checks"], readings: HomeworkAssessmentEvidence[]) {
  if (checks.length !== 2 || readings.length !== 2 || readings[0].model === readings[1].model) return;

  const [first, second] = checks.map(check => check.coloring);
  if (!first || !second || first.sentence !== second.sentence
    || JSON.stringify(first.legend) !== JSON.stringify(second.legend)) return;

  return { ...first, marks: first.marks.map((mark, index) => mark === second.marks[index] ? mark : null) };
}

function coloringHint(checks: HomeworkAssessmentEvidence["checks"], status: ExerciseResult["status"] | undefined) {
  const [first, second] = checks;
  if (status === "conflicting" || status === "unreadable") {
    const words = status === "conflicting" && first?.wordColoring && second?.wordColoring
      ? differentColoringWords(first.answerRead, second.answerRead) : "";
    if (words) return `Šiame sakinyje neaiškiai matyti žymėjimas. Patikslink, kaip pažymėjai ${words}.`;

    return "Šiame sakinyje neaiškiai matyti žymėjimas. Patikslink spalvas arba pateik ryškesnę nuotrauką.";
  }
  if (status !== "incorrect" || checks.length !== 2) return "";

  const words = [...new Set(first.wordColoring?.filter(word => second.wordColoring?.includes(word)))];
  const names = words.slice(0, 4).map(word => `„${word}“`).join(", ");
  return names ? sanitizeFreeText(`Dar kartą patikrink, kaip pažymėjai ${names}.`, 300) : "";
}

function differentColoringWords(first: string, second: string) {
  const marks = second.split(" | ");
  const words = first.split(" | ").flatMap((mark, index) => {
    const [word] = mark.split(" = ");
    return mark === marks[index] ? [] : [word];
  });
  return sanitizeFreeText([...new Set(words)].slice(0, 4).map(word => `„${word}“`).join(", "), 220);
}

export function buildPhotoChecklist(
  schoolText: string,
  first: HomeworkAssessmentEvidence | null,
  second: HomeworkAssessmentEvidence | null,
): HomeworkChecklist {
  const originals = [first, second].filter(reading => reading !== null);
  const scope = numberedPage(schoolText);
  const observed = originals.flatMap(listedParts);
  const coloringParts = originals.flatMap(reading => reading.checks.filter(check => check.wordColoring).map(check => check.part));
  const labels = scope ? numberedPageRows(scope, observed, coloringParts) : observed;
  const rows = new Set(labels);
  const readings = scope ? originals.map(reading => scopeReading(reading, scope, rows)) : originals;
  const [left, right] = readings.map(normalizeReading);
  const results = left ? reconcileExercises(left, right) : [];
  const byId = new Map(results.map(result => [result.key, result]));
  const exercises = [...new Map(labels.map(label => photoExercise(label, byId, readings))
    .filter(exercise => exercise.id).map(exercise => [exercise.id, exercise])).values()];
  if (scope) {
    exercises.forEach(exercise => { exercise.required = true; });
  } else {
    includeSchoolReferences(exercises, requiredReferences(schoolText, readings));
  }

  const completeInventory = Boolean(left && right && exercises.length === results.length
    && exercises.length <= MAX_EXERCISES && sameInventory(left, right, results));
  if (completeInventory) exercises.forEach(exercise => { exercise.required = true; });

  const checklist: HomeworkChecklist = {
    version: 0,
    scope: completeInventory ? "photos" : "unconfirmed",
    exercises,
    ...(scope && { numberedLayout: true }),
  };
  return withSharedQuestionContext(checklist, readings[0] ?? null, readings[1] ?? null);
}

function requiredReferences(schoolText: string, readings: HomeworkAssessmentEvidence[]) {
  const reported = readings.flatMap(reading => reading.schoolParts ?? []);
  const agreed = reported.filter(label => readings.length === 2 && readings.every(reading =>
    reading.schoolParts?.some(part => exerciseIdentity(part).id === exerciseIdentity(label).id)));

  return [...schoolReferences(schoolText), ...agreed];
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
  if (checklist.numberedLayout && hasOverlappingAdditions(remaining, additions)) return null;
  if (confirm && !exercises.length) return null;

  return {
    ...checklist,
    scope: confirm ? "child" as const : checklist.scope,
    exercises,
  };
}

export function repairPhotoChecklist(checklist: HomeworkChecklist, schoolText: string): HomeworkChecklist {
  if (checklist.numberedLayout || checklist.version !== 0 || checklist.scope !== "unconfirmed") return checklist;
  const scope = numberedPage(schoolText);
  if (!scope) return checklist;

  const labels = numberedPageRows(scope, checklist.exercises.map(exercise => exercise.name));
  const exercises = labels.map(label => {
    const identity = exerciseIdentity(label);
    const existing = checklist.exercises.find(exercise => exercise.id === identity.id);
    return existing ? { ...existing, ...identity, required: true } : newExercise(label, true);
  });

  return { ...checklist, exercises, numberedLayout: true };
}

function overlapsNumberedRow(page: number, candidate: ChecklistExercise, existing: ChecklistExercise) {
  const next = numberedPart(candidate.name, page);
  const previous = numberedPart(existing.name, page);

  return next && previous && next.number === previous.number
    && (!next.child || !previous.child || next.child === previous.child);
}

function hasOverlappingAdditions(existing: ChecklistExercise[], additions: ChecklistExercise[]) {
  return additions.some((row, index) => [...existing, ...additions.slice(0, index)].some(other => {
    const page = other.page ?? row.page ?? existing.find(exercise => exercise.page !== null)?.page;
    return page != null && overlapsNumberedRow(page, row, other);
  }));
}

function coloringRowsForSavedExercise(page: number, exercise: ChecklistExercise, previous: HomeworkChecklist, next: HomeworkChecklist) {
  if (next.scope !== "photos" || exercise.status === "correct" || exercise.checkedBy === "text"
    || exercise.answer || exercise.questionCorrection || exercise.removalRequested) return [];

  const part = numberedPart(exercise.name, page);
  if (!part || part.suffix || previous.exercises.some(row => row.id !== exercise.id
    && overlapsNumberedRow(page, row, exercise))) return [];

  return next.exercises.filter(row => row.wordColoring && overlapsNumberedRow(page, row, exercise));
}

export function mergePhotoChecklist(previous: HomeworkChecklist, next: HomeworkChecklist, schoolText = ""): HomeworkChecklist {
  const scope = numberedPage(schoolText);
  if (scope && previous.version === 0 && previous.scope === "unconfirmed" && next.scope === "photos") {
    return next;
  }

  const incoming = new Map(next.exercises.map(exercise => [exercise.id, exercise]));
  const exercises = previous.exercises.flatMap(exercise => {
    const updated = incoming.get(exercise.id);
    incoming.delete(exercise.id);
    if (updated) {
      return [{ ...updated, required: exercise.required || updated.required, removalRequested: exercise.removalRequested }];
    }

    const coloringRows = scope ? coloringRowsForSavedExercise(scope.page, exercise, previous, next) : [];
    if (coloringRows.length) {
      coloringRows.forEach(row => incoming.delete(row.id));
      return coloringRows;
    }

    // A verified error at a different level cannot identify which saved row to fix.
    const conflicting = scope && next.exercises.some(row => row.status === "incorrect"
      && overlapsNumberedRow(scope.page, row, exercise));
    return [conflicting && exercise.status === "correct"
      ? { ...exercise, status: "needs_input" as const, checkedBy: null }
      : exercise];
  });
  const additions = [...incoming.values()].filter(exercise => !scope
    || !previous.exercises.some(existing => overlapsNumberedRow(scope.page, exercise, existing)));

  return { ...next, scope: previous.scope, exercises: [...exercises, ...additions],
    ...(scope && { numberedLayout: true }) };
}
