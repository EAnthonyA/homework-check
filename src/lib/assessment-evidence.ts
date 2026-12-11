import { MAX_EXERCISES, parseInventory } from "./exercise-progress";
import { sanitizeFreeText } from "./sanitize";
import { parseStoredColoring } from "./word-coloring";
import { parseBlankAnswers } from "./fill-blanks";

export function parseAssessmentEvidence(value: unknown) {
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
    const questionRead = text(check.questionRead, 2_000) || "neįskaitoma";
    const blankAnswers = parseBlankAnswers(check.blankAnswers, questionRead);
    return [{
      part: text(check.part, 100) || "numeris neįskaitomas",
      verdict: allowed(check.verdict, ["correct", "incorrect", "unverifiable"] as const, "unverifiable"),
      questionRead,
      answerRead: text(check.answerRead, 2_000) || "neįskaitoma",
      reason: text(check.reason) || "AI nepateikė priežasties.",
      ...(wordColoring && { wordColoring }),
      ...(coloring && { coloring }),
      ...(blankAnswers && { blankAnswers }),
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

export function parseDebug(value: string | null) {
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
