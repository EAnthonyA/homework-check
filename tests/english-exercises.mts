// Adapted from the anonymized English grammar example in grading-quality.mts.
// The two readers disagree on completeness and one transcription, and omit 2 (4).
export function englishWorksheet(verifier: boolean) {
  const parts = ["2 (1)", "2 (2)", "2 (3)", "2 (4)"];
  const checks = [
    { part: parts[0], questionRead: "___ you play tennis?", answerRead: "Do", verdict: "correct" },
    { part: parts[1], questionRead: "___ Dan and Lisa watch TV?", answerRead: "Does", verdict: "incorrect" },
    { part: parts[2], questionRead: "___ she swim?", answerRead: verifier ? "Do" : "Does", verdict: verifier ? "incorrect" : "correct" },
  ].map(check => ({ ...check, reason: "Patikrink veiksnį." }));
  return {
    done: verifier, correct: false, canVerifyCorrectness: true, summary: "Peržiūrėk antrą pratimą.",
    goodParts: [], needsWork: ["2 (2) — Suskaičiuok, apie kiek žmonių klausiama."],
    debug: { taskTextVisibility: "clear", handwritingLegibility: "clear", notes: [], checks, assignedParts: parts },
  };
}
