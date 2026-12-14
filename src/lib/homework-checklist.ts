import type { HomeworkAssessmentEvidence } from "./ai";
import { exerciseKey, MAX_EXERCISES, questionReading, reconcileExercises, sameInventory, type ExerciseResult } from "./exercise-progress";
import { sanitizeFreeText } from "./sanitize";
import type { ColoringTask } from "./coloring-task";
import { blankSegments, hasSentenceBlanks } from "./fill-blanks";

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
  blankAnswers?: Array<string | null>;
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
  blankAnswers?: string[];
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

// An explicit exercise list can refer to one page or span several pages.
function numberedAssignment(text: string) {
  const page = String.raw`\b(?:p(?:sl)?\.?|page|puslapis|puslapiai)\s*(\d+)(?:\s*[-–—]\s*\d+)?\b`;
  const separator = String.raw`(?:\s*[,–—-]\s*|\s+ir\s+)`;
  const numbers = String.raw`\d+(?:${separator}\d+)*`;
  const references = schoolReferences(text);
  if (!references.length || references.some(reference => !reference.startsWith("p. "))) return null;
  if ([...text.matchAll(new RegExp(page, "giu"))].length !== 1) return null;

  const before = text.match(new RegExp(`(?<![\\p{L}\\d.,])(${numbers})\\s+(?:užduoči\\p{L}*|užduot\\p{L}*|pratim\\p{L}*)\\s+${page}`, "iu"));
  const bareList = text.match(new RegExp(`(?<![\\p{L}\\d.,])(${numbers}${separator}\\d+)\\s+${page}`, "iu"));
  const after = text.match(new RegExp(`${page}\\s*,\\s*(?:užduotys\\s+|pratimai\\s+)?(${numbers})(?![\\p{L}\\d]|\\.\\s*\\d|\\s*[,–—-]\\s*\\d)`, "iu"));
  const listed = before?.[1] ?? bareList?.[1] ?? after?.[2];
  if (!listed) return null;

  const groups = listed.split(/\s*,\s*|\s+ir\s+/iu).map(entry => {
    const [start, end] = entry.split(/\s*[-–—]\s*/u).map(Number);
    return numbersInRange(start, end ?? start);
  });
  const requested = groups.flat();
  if (groups.some(group => !group.length) || requested.length > MAX_EXERCISES) return null;

  return { pages: references.map(reference => Number(reference.slice(3))), numbers: [...new Set(requested)] };
}

type NumberedAssignment = NonNullable<ReturnType<typeof numberedAssignment>>;

function numberedPart(label: string) {
  const { id, page } = exerciseIdentity(label);
  const key = page === null ? id : id.slice(`p-${page}-`.length);
  const match = key.match(/^(\d+)(?:-(.+))?$/u);
  if (!match) return null;

  const rawSuffix = match[2] ?? "";
  const sentence = rawSuffix.match(/^(?:užd-)?(\d+)-sakinys$/u);
  const suffix = rawSuffix === "užd" ? "" : sentence?.[1] ?? rawSuffix;
  const child = /^(?:\d+|[a-z])$/u.test(suffix) ? suffix : "";

  return { number: Number(match[1]), page, suffix, child };
}

type NumberedPart = NonNullable<ReturnType<typeof numberedPart>>;
type NumberedFamily = Pick<NumberedPart, "page" | "number">;

function numberedFamilies(scope: NumberedAssignment, labels: string[]): NumberedFamily[] {
  const parts = labels.map(numberedPart).filter(part => part !== null);
  return scope.numbers.flatMap(number => {
    const observed = parts.filter(part => part.number === number && part.page !== null).map(part => part.page);
    const pages = scope.pages.length === 1 ? scope.pages : [...new Set(observed)];
    return (pages.length ? pages : [null]).map(page => ({ number, page }));
  });
}

function resolveNumberedPart(label: string, families: NumberedFamily[]) {
  const part = numberedPart(label);
  if (!part) return null;

  const candidates = families.filter(family => family.number === part.number
    && (part.page === null || family.page === part.page));
  if (candidates.length !== 1) return null;

  const { page, number } = candidates[0];
  const root = page === null ? String(number) : `p. ${page}, ${number}`;
  const separator = /^\d+$/u.test(part.child) ? "." : "";

  return { ...part, root, label: part.child ? root + separator + part.child : root };
}

function numberedPhotoLabels(families: NumberedFamily[], readings: HomeworkAssessmentEvidence[]) {
  const checked = readings.flatMap(reading => reading.checks.map(check => check.part));
  const checkedParts = checked.map(label => resolveNumberedPart(label, families));
  const splitRoots = new Set(checkedParts.flatMap(part => part?.child ? [part.root] : []));
  const inventory = readings.flatMap(reading => reading.assignedParts ?? []).filter(label => {
    const part = resolveNumberedPart(label, families);
    return part && (part.suffix || !splitRoots.has(part.root));
  });

  return [...checked, ...inventory];
}

function numberedRows(families: NumberedFamily[], labels: string[], sentenceParts: string[] = []) {
  const parts = labels.map(label => resolveNumberedPart(label, families)).filter(part => part !== null);
  const sentenceRoots = new Set(sentenceParts.flatMap(label => {
    const part = resolveNumberedPart(label, families);
    return part && /^\d+$/u.test(part.child) ? [part.root] : [];
  }));

  return families.flatMap(({ page, number }) => {
    const root = page === null ? String(number) : `p. ${page}, ${number}`;
    const family = parts.filter(part => part.root === root);
    if (sentenceRoots.has(root)) return orderedChildren(family.filter(part => /^\d+$/u.test(part.child)));

    // A whole exercise and its fragments cannot both be required. Keep the whole
    // when the readers disagree about the split. Fragment verdicts cannot grade it.
    if (!family.length || family.some(part => !part.child)) return [root];

    return orderedChildren(family);
  });
}

function orderedChildren(parts: Array<{ label: string }>) {
  return [...new Set(parts.map(part => part.label))].sort((a, b) => a.localeCompare(b, "lt", { numeric: true }));
}

function scopeReading(reading: HomeworkAssessmentEvidence, families: NumberedFamily[], rows: Set<string>) {
  const canonical = (label: string) => canonicalNumberedPart(label, families, rows);
  const assignedParts = reading.assignedParts?.map(canonical);
  const checks = reading.checks.map(check => ({ check, part: canonical(check.part) }));
  const partialFamilies = new Set(checks.filter(({ part }) => !part)
    .map(({ check }) => resolveNumberedPart(check.part, families)?.root));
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

function canonicalNumberedPart(label: string, families: NumberedFamily[], rows: Set<string>) {
  const part = resolveNumberedPart(label, families);
  return part && part.suffix === part.child && rows.has(part.label) ? part.label : "";
}

function numberedPageCoverage(scope: NumberedAssignment, families: NumberedFamily[]) {
  const observed = new Set(families.map(family => family.page));
  return observed.size === scope.pages.length && scope.pages.every(page => observed.has(page));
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

  if (readingsForPart.some(check => check.wordColoring)) {
    return withColoringFeedback(exercise, readingsForPart, status, readings);
  }

  return withSentenceBlanks(exercise, readingsForPart, readings);
}

function withoutSlots(text: string) {
  return questionReading(text.replace(/_{3,}/gu, "").replace(/\s+([.,!?])/gu, "$1"));
}

function withSentenceBlanks(
  exercise: ChecklistExercise,
  checks: HomeworkAssessmentEvidence["checks"],
  readings: HomeworkAssessmentEvidence[],
): ChecklistExercise {
  // Recover a missed slot only if the other reader saw the same words and punctuation.
  const sentence = checks.find(check =>
    hasSentenceBlanks(check.questionRead, check.blankAnswers)
    && withoutSlots(check.questionRead) === withoutSlots(exercise.question));
  if (!sentence || !exercise.question) return exercise;

  const question = sentence.questionRead;
  const blankAnswers = agreedBlankAnswers(exercise, checks, readings) ?? blankSegments(question).slice(1).map(() => null);

  return { ...exercise, question, blankAnswers };
}

function agreedBlankAnswers(
  exercise: ChecklistExercise,
  checks: HomeworkAssessmentEvidence["checks"],
  readings: HomeworkAssessmentEvidence[],
) {
  if (!exercise.questionConfirmed || checks.length !== 2 || readings.length !== 2 || readings[0].model === readings[1].model) return;

  const [first, second] = checks.map(check => check.blankAnswers);
  if (!first || !second || first.length !== second.length) return;

  return first.map((answer, index) => answer?.normalize("NFC") === second[index]?.normalize("NFC") ? answer : null);
}

function withColoringFeedback(
  exercise: ChecklistExercise,
  checks: HomeworkAssessmentEvidence["checks"],
  status: ExerciseResult["status"] | undefined,
  readings: HomeworkAssessmentEvidence[],
): ChecklistExercise {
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

function photoLayout(scope: NumberedAssignment | null, originals: HomeworkAssessmentEvidence[]) {
  const observed = originals.flatMap(listedParts);
  if (!scope) return { labels: observed, readings: originals, hasPageCoverage: true };

  const sentenceParts = originals.flatMap(reading =>
    reading.checks.filter(check => check.wordColoring || check.blankAnswers).map(check => check.part));
  const families = numberedFamilies(scope, observed);
  const labels = numberedRows(families, numberedPhotoLabels(families, originals), sentenceParts);
  const rows = new Set(labels);

  return {
    labels,
    readings: originals.map(reading => scopeReading(reading, families, rows)),
    hasPageCoverage: numberedPageCoverage(scope, families),
  };
}

export function buildPhotoChecklist(
  schoolText: string,
  first: HomeworkAssessmentEvidence | null,
  second: HomeworkAssessmentEvidence | null,
): HomeworkChecklist {
  const originals = [first, second].filter(reading => reading !== null);
  const scope = numberedAssignment(schoolText);
  const { labels, readings, hasPageCoverage } = photoLayout(scope, originals);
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
    && exercises.length <= MAX_EXERCISES && sameInventory(left, right, results)
    && hasPageCoverage);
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

export function repairPhotoChecklist(
  checklist: HomeworkChecklist,
  schoolText: string,
  first: HomeworkAssessmentEvidence | null = null,
  second: HomeworkAssessmentEvidence | null = null,
): HomeworkChecklist {
  if (checklist.numberedLayout || checklist.version !== 0 || checklist.scope !== "unconfirmed") return checklist;
  const scope = numberedAssignment(schoolText);
  if (!scope) return checklist;

  const readings = [first, second].filter(reading => reading !== null);
  const savedLabels = checklist.exercises.map(exercise => exercise.name);
  const families = numberedFamilies(scope, [...savedLabels, ...readings.flatMap(listedParts)]);
  const recovered = readings.length ? buildPhotoChecklist(schoolText, first, second) : null;
  const labels = recovered?.exercises.map(exercise => exercise.name) ?? numberedRows(families, savedLabels);
  const saved = savedNumberedRows(checklist.exercises, families, new Set(labels));
  if (!saved) return checklist;

  return { ...checklist, exercises: labels.map(label => {
    const existing = saved.get(label);
    const fresh = recovered?.exercises.find(exercise => exercise.name === label);
    if (existing && (hasSavedProgress(existing) || !fresh)) {
      return { ...existing, ...exerciseIdentity(label), required: true };
    }

    return fresh ?? newExercise(label, true);
  }), numberedLayout: true };
}

function savedNumberedRows(exercises: ChecklistExercise[], families: NumberedFamily[], rows: Set<string>) {
  const saved = new Map<string, ChecklistExercise>();

  for (const exercise of exercises) {
    const label = canonicalNumberedPart(exercise.name, families, rows);
    const progressed = hasSavedProgress(exercise);
    if (!label && progressed) return null;
    if (label && (!saved.has(label) || progressed)) saved.set(label, exercise);
  }

  return saved;
}

function hasSavedProgress(exercise: ChecklistExercise) {
  return exercise.status === "correct" || exercise.checkedBy === "text"
    || Boolean(exercise.answer || exercise.questionCorrection || exercise.proposedQuestion || exercise.removalRequested);
}

function overlapsNumberedRow(candidate: ChecklistExercise, existing: ChecklistExercise) {
  const next = numberedPart(candidate.name);
  const previous = numberedPart(existing.name);
  return next && previous && next.number === previous.number
    && (next.page === null || previous.page === null || next.page === previous.page)
    && (!next.child || !previous.child || next.child === previous.child);
}

function hasOverlappingAdditions(existing: ChecklistExercise[], additions: ChecklistExercise[]) {
  return additions.some((row, index) => [...existing, ...additions.slice(0, index)].some(other =>
    overlapsNumberedRow(row, other)));
}

function mergeExercise(previous: ChecklistExercise, next: ChecklistExercise): ChecklistExercise {
  // Retained photos may still show the original answer that was corrected in the app.
  const keepCorrect = previous.status === "correct" && (previous.checkedBy === "text" || next.status !== "incorrect");
  const inconclusive = next.status === "error" || next.status === "needs_input";
  const keepEvidence = inconclusive && (previous.checkedBy !== null || hasSavedProgress(previous));
  const evidence = keepCorrect || keepEvidence ? previous : next;
  const { id, name, page } = next.page === null ? previous : next;

  return { ...evidence, id, name, page, required: previous.required || next.required, removalRequested: previous.removalRequested };
}

function mergeKey(exercise: ChecklistExercise, families: NumberedFamily[]) {
  const part = resolveNumberedPart(exercise.name, families);
  return part && part.suffix === part.child ? exerciseIdentity(part.label).id : exercise.id;
}

function overlappingFamily(exercise: ChecklistExercise, other: ChecklistExercise, families: NumberedFamily[]) {
  const part = resolveNumberedPart(exercise.name, families);
  const candidate = resolveNumberedPart(other.name, families);
  return part && candidate && part.root === candidate.root && overlapsNumberedRow(exercise, other);
}

function mergeMissingExercise(
  exercise: ChecklistExercise,
  previous: HomeworkChecklist,
  next: HomeworkChecklist,
  incoming: Map<string, ChecklistExercise>,
  families: NumberedFamily[],
) {
  const overlaps = next.exercises.filter(row => overlappingFamily(row, exercise, families));
  const part = numberedPart(exercise.name);
  const canSplit = part && !part.suffix && !hasSavedProgress(exercise) && next.scope === "photos"
    && !previous.exercises.some(row => row.id !== exercise.id && overlappingFamily(row, exercise, families));
  const provisional = previous.version === 0 && previous.scope === "unconfirmed";
  const children = canSplit ? overlaps.filter(row => provisional || row.wordColoring) : [];

  if (children.length) {
    children.forEach(row => incoming.delete(mergeKey(row, families)));
    return children;
  }

  // A verified error at a different level cannot identify which saved row to fix.
  if (exercise.status === "correct" && exercise.checkedBy !== "text" && overlaps.some(row => row.status === "incorrect")) {
    return [{ ...exercise, status: "needs_input" as const, checkedBy: null }];
  }

  return [exercise];
}

export function mergePhotoChecklist(previous: HomeworkChecklist, next: HomeworkChecklist, schoolText = ""): HomeworkChecklist {
  const scope = numberedAssignment(schoolText);
  const families = scope ? numberedFamilies(scope, [...previous.exercises, ...next.exercises].map(row => row.name)) : [];
  const incoming = new Map(next.exercises.map(exercise => [mergeKey(exercise, families), exercise]));
  const exercises = previous.exercises.flatMap(exercise => {
    const key = mergeKey(exercise, families);
    const updated = incoming.get(key);
    if (updated) {
      incoming.delete(key);
      return [mergeExercise(exercise, updated)];
    }

    return mergeMissingExercise(exercise, previous, next, incoming, families);
  });
  const additions = [...incoming.values()].filter(exercise => !scope
    || !previous.exercises.some(existing => overlapsNumberedRow(exercise, existing)));
  const merged = [...exercises, ...additions];
  const checked = new Set(next.exercises.map(exercise => mergeKey(exercise, families)));
  const confirmed = scope && previous.version === 0 && next.scope === "photos"
    && checked.size === merged.length && merged.every(row => checked.has(mergeKey(row, families)));

  return {
    ...next,
    scope: confirmed && previous.scope === "unconfirmed" ? next.scope : previous.scope,
    exercises: merged,
    ...(scope && { numberedLayout: true }),
  };
}
