import type { HomeworkEvaluation } from "./ai";
import { exerciseKey, reconcileExercises } from "./exercise-progress";

export function sameCorrectEvidence(first: HomeworkEvaluation, second: HomeworkEvaluation): boolean {
  if (![first, second].every(result => result.done && result.correct && result.canVerifyCorrectness)) return false;
  const results = reconcileExercises(first.debug, second.debug);
  return results.length > 0 && results.length === first.debug.checks.length
    && results.length === second.debug.checks.length && results.every(result => result.status === "correct");
}

export function reconcileHomeworkEvaluations(
  initial: HomeworkEvaluation,
  verification: HomeworkEvaluation,
): HomeworkEvaluation {
  const results = reconcileExercises(initial.debug, verification.debug, initial.needsWork);
  const wrong = new Set(results.filter(result => result.status === "incorrect").map(result => result.key));
  const confirmedChecks = initial.debug.checks.filter(check => wrong.has(exerciseKey(check.part)));
  const agreed = results.length > 0 && results.every(result => ["correct", "incorrect"].includes(result.status))
    && initial.done === verification.done && initial.correct === verification.correct;
  const needsWork = results.filter(result => result.status === "incorrect").map(result => result.part + " — " + result.hint);
  return {
    ...initial,
    done: initial.done && verification.done,
    correct: wrong.size ? false : null,
    needsClearerPhoto: false,
    summary: wrong.size ? "Pasitikrink pažymėtą dalį." : "Peržiūrėk patikrintas dalis.",
    goodParts: results.filter(result => result.status === "correct").map(result => result.part + " — teisinga"),
    needsWork,
    debug: {
      ...initial.debug,
      initialAssessmentRejected: !agreed,
      confirmedChecks,
      verification: verification.debug,
      verificationRawResponse: verification.debug.rawResponse,
    },
  };
}

export function unconfirmedHomeworkEvaluation(initial: HomeworkEvaluation): HomeworkEvaluation {
  return {
    ...initial,
    correct: null,
    needsClearerPhoto: false,
    summary: "Pakartotinis patikrinimas nepavyko. Šią dalį gali patikrinti dar kartą.",
    goodParts: [],
    needsWork: [],
    debug: {
      ...initial.debug,
      initialAssessmentRejected: true,
      notes: ["Pirminė klaida nepatvirtinta: nepriklausomas AI patikrinimas nepasiekiamas.", ...initial.debug.notes].slice(0, 10),
    },
  };
}
