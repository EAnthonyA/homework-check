import { exerciseKey, questionReading, MAX_EXERCISES, parseInventory, reconcileExercises, sameInventory, type ExerciseResult } from "./exercise-progress";
import { assignmentText, currentTextCheck, getChecklist, listExerciseRetries, type HomeworkRow, type RetryRecord, type SubmissionWithUser } from "./repo";
import { sanitizeFreeText } from "./sanitize";
import { buildPhotoChecklist, exerciseIdentity, withSharedQuestionContext, type ChecklistView } from "./homework-checklist";
import { parseStoredColoring } from "./word-coloring";

function parseFeedbackParts(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").map((item) => sanitizeFreeText(item, 300)).filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function parseAssessmentEvidence(value: unknown) {
  if (typeof value !== "object" || value === null) return null;
  const debug = value as Record<string, unknown>;
  const text = (item: unknown, maxLength = 400) => typeof item === "string" ? sanitizeFreeText(item, maxLength) : "";
  const allowed = <T extends string>(item: unknown, values: readonly T[], fallback: T) =>
    typeof item === "string" && values.includes(item as T) ? item as T : fallback;
  const checks = Array.isArray(debug.checks) ? debug.checks.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const check = item as Record<string, unknown>;
    const wordColoring = Array.isArray(check.wordColoring) ? check.wordColoring
      .filter((word): word is string => typeof word === "string")
      .slice(0, 100).map(word => sanitizeFreeText(word, 100)).filter(Boolean) : undefined;
    const coloring = parseStoredColoring(check.coloring);
    return [{
      part: text(check.part, 100) || "numeris neįskaitomas",
      verdict: allowed(check.verdict, ["correct", "incorrect", "unverifiable"] as const, "unverifiable"),
      questionRead: text(check.questionRead, 2_000) || "neįskaitoma",
      answerRead: text(check.answerRead, 2_000) || "neįskaitoma",
      reason: text(check.reason) || "AI nepateikė priežasties.",
      ...(wordColoring && { wordColoring }),
      ...(coloring && { coloring }),
    }];
  }).slice(0, MAX_EXERCISES) : [];
  const notes = Array.isArray(debug.notes)
    ? debug.notes.filter((item): item is string => typeof item === "string").map((item) => sanitizeFreeText(item, 300)).filter(Boolean).slice(0, 10)
    : [];
  return {
    model: text(debug.model, 200),
    taskTextVisibility: allowed(debug.taskTextVisibility, ["clear", "partial", "missing", "unknown"] as const, "unknown"),
    handwritingLegibility: allowed(debug.handwritingLegibility, ["clear", "mixed", "unclear", "unknown"] as const, "unknown"),
    checks,
    assignedParts: parseInventory(debug.assignedParts, debug.checks),
    schoolParts: parseInventory(debug.schoolParts, debug.checks),
    checksTruncated: debug.checksTruncated === true,
    notes,
    rawResponse: text(debug.rawResponse, 6_000),
  };
}

function parseDebug(value: string | null) {
  if (!value) return null;

  try {
    const parsed: unknown = JSON.parse(value);
    const evidence = parseAssessmentEvidence(parsed);

    if (!evidence) return null;

    const debug = parsed as Record<string, unknown>;
    const legacyRejection = evidence.notes.some((note) => note.includes("nepatvirtino tų pačių klaidų"));

    return {
      ...evidence,
      manualTaskVerified: debug.manualTaskVerified === true,
      confirmedChecks: parseAssessmentEvidence({ checks: debug.confirmedChecks })?.checks ?? [],
      initialAssessmentRejected: debug.initialAssessmentRejected === true || legacyRejection,
      verification: parseAssessmentEvidence(debug.verification),
      focusedRecheck: parseAssessmentEvidence(debug.focusedRecheck),
      verificationRawResponse: typeof debug.verificationRawResponse === "string"
        ? sanitizeFreeText(debug.verificationRawResponse, 6_000)
        : "",
    };
  } catch {
    return null;
  }
}

function applyAttempts(results: ExerciseResult[], retries: RetryRecord[]) {
  const byKey = new Map(results.map(item => [item.key, item]));

  for (const row of retries) {
    const key = exerciseKey(row.exercise_key);
    const item = byKey.get(key);
    if (item) byKey.set(key, applyAttempt(item, row));
  }

  return [...byKey.values()];
}

function applyAttempt(item: ExerciseResult, row: RetryRecord): ExerciseResult {
  const attempt = row.attempt;

  if (row.status === "correct" || row.status === "incorrect") {
    return { ...item, status: row.status, hint: row.hint, attempt, retry: "resolved",
      action: row.status === "incorrect" ? "revise" : null };
  }

  if (row.status === "inconclusive" && !row.answer) {
    const clarification = focusedClarification(item, row);
    if (clarification) return { ...clarification, attempt };
  }

  const pending = row.status === "pending" && row.deadline > Date.now();
  return { ...item, status: "unchecked", hint: "", action: null, attempt, retry: pending ? "pending" : "inconclusive" };
}

function focusedClarification(item: ExerciseResult, row: RetryRecord) {
  const { readings } = parentRetryEvidence(row);
  if (readings.length !== 2 || readings.some(reading => reading.checks.length !== 1 || reading.checksTruncated)) return null;

  const [first, second] = readings;
  const result = reconcileExercises(first, second).find(part => part.key === item.key);
  if (result?.action !== "clarify" || !result.question) return null;
  if (item.question && questionReading(item.question) !== questionReading(result.question)) return null;

  return result;
}

function parentRetryEvidence(row: RetryRecord) {
  const readings: unknown[] = row.evidence ? JSON.parse(row.evidence) : [];
  return { key: row.exercise_key, attempt: row.attempt, answer: row.answer, photo: row.photo,
    readings: readings.map(parseAssessmentEvidence).filter(evidence => evidence !== null) };
}

type ParsedDebug = ReturnType<typeof parseDebug>;

function exerciseProgress(s: SubmissionWithUser, debug: ParsedDebug, needsWork: string[], includeDebug: boolean) {
  const first = s.ai_correct === 1 && debug?.focusedRecheck ? debug.focusedRecheck : debug;
  const initial = first ? reconcileExercises(first, debug?.verification, needsWork) : [];
  const retries = initial.length ? listExerciseRetries(s.id, s.revision) : [];

  return {
    exercises: applyAttempts(initial, retries),
    knownScope: Boolean(first && debug?.verification && sameInventory(first, debug.verification, initial)),
    retryEvidence: includeDebug ? retries.map(parentRetryEvidence) : [],
  };
}

function incorrectReadings(debug: ParsedDebug) {
  const checks = debug?.initialAssessmentRejected ? debug.confirmedChecks : debug?.checks;
  return (checks ?? []).filter(check => check.verdict === "incorrect")
    .map(({ part, questionRead, answerRead }) => ({ part, questionRead, answerRead }));
}

function legacyChecklist(homework: HomeworkRow, debug: ParsedDebug, results: ExerciseResult[], unverifiedManualTask: boolean) {
  const first = debug?.focusedRecheck ?? debug;
  const checklist = buildPhotoChecklist([homework.description, homework.details].join("\n"), first, debug?.verification ?? null);
  const resolved = new Map(results.filter(result => result.retry === "resolved").map(result => [exerciseIdentity(result.part).id, result]));

  return {
    ...checklist,
    exercises: checklist.exercises.map(exercise => {
      const result = resolved.get(exercise.id);
      if (unverifiedManualTask && exercise.status === "correct" && !result) {
        return { ...exercise, status: "needs_input" as const, checkedBy: null };
      }
      if (result?.status !== "correct" && result?.status !== "incorrect") return exercise;
      return { ...exercise, status: result.status, hint: result.hint, checkedBy: "photos" as const };
    }),
  };
}

function checkingExerciseIds(submission: SubmissionWithUser, homework: HomeworkRow | undefined, version: number) {
  if (!homework || homework.done_at) return [];

  const pending = currentTextCheck(submission, version);
  if (!pending || pending.deadline <= Date.now() || pending.completion_version !== homework.completion_version) return [];

  const request = JSON.parse(pending.request) as { exercises: Array<{ id: string }> };
  return request.exercises.map(exercise => exercise.id);
}

function checklistView(
  submission: SubmissionWithUser,
  homework: HomeworkRow | undefined,
  debug: ParsedDebug,
  exercises: ExerciseResult[],
): ChecklistView | null {
  const stored = getChecklist(submission);
  if (!stored) {
    if (!homework || homework.done_at || (!debug && !submission.ai_error)) return null;
    const unverifiedManualTask = submission.ai_used_manual_task === 1 && !debug?.manualTaskVerified;
    return { ...legacyChecklist(homework, debug, exercises, unverifiedManualTask), checking: [], assignmentChanged: false };
  }

  const checklist = withSharedQuestionContext(stored.checklist, debug, debug?.verification ?? null);
  const checking = checkingExerciseIds(submission, homework, checklist.version);
  return { ...checklist, checking, assignmentChanged: Boolean(homework && !homework.done_at && stored.assignment !== assignmentText(homework)) };
}

export function submissionView(s: SubmissionWithUser, includeDebug = false, homework?: HomeworkRow) {
  const debug = parseDebug(s.ai_debug);
  const needsWork = parseFeedbackParts(s.ai_needs_work);
  const progress = exerciseProgress(s, debug, needsWork, includeDebug);

  return {
    ...progress,
    checklist: checklistView(s, homework, debug, progress.exercises),
    userId: s.user_id,
    userName: sanitizeFreeText(s.user_name, 200),
    imagePath: s.image_path,
    imagePaths: s.image_paths ? JSON.parse(s.image_paths) as string[] : [s.image_path],
    revision: s.revision,
    createdAt: s.created_at,
    aiDone: s.ai_done === null ? null : s.ai_done === 1,
    aiCorrect: s.ai_correct === null ? null : s.ai_correct === 1,
    aiCanVerifyCorrectness: s.ai_can_verify_correctness === null ? null : s.ai_can_verify_correctness === 1,
    aiNeedsClearerPhoto: s.ai_needs_clearer_photo === 1,
    aiSummary: s.ai_summary,
    aiGoodParts: parseFeedbackParts(s.ai_good_parts),
    aiNeedsWork: needsWork,
    aiReadings: s.ai_correct === 0 ? incorrectReadings(debug) : [],
    aiDebug: includeDebug ? debug : null,
    manualTaskText: s.manual_task_text,
    aiUsedManualTask: s.ai_used_manual_task === 1,
    aiManualTaskVerified: debug?.manualTaskVerified === true,
    aiError: s.ai_error,
    aiEvaluatedAt: s.ai_evaluated_at,
    learningReason: s.learning_reason,
    learningQuestion: s.learning_question,
    learningGuidance: s.learning_guidance,
  };
}
