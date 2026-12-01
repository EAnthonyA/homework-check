import { progressLabel } from "@/lib/exercise-progress";
import type { SubmissionView } from "./types";

// Renders the AI evaluation as a teacher's hand-written margin note.
// Returns null when there is nothing to show (not evaluated yet and no error).

type Verdict =
  | { kind: "none" }
  | { kind: "error" }
  | { kind: "notDone" }
  | { kind: "needsTaskPhoto" }
  | { kind: "needsClearerPhoto" }
  | { kind: "manualReview" }
  | { kind: "done"; correct: boolean | null };

const styles = {
  error: { text: "text-slate", mark: "mark-slate", label: "Neįvertinta" },
  notDone: { text: "text-pen-deep", mark: "mark-pen", label: "Neatlikta" },
  needsTaskPhoto: { text: "text-honey-deep", mark: "mark-honey", label: "Reikia užduočių" },
  needsClearerPhoto: { text: "text-honey-deep", mark: "mark-honey", label: "Reikia aiškesnės nuotraukos" },
  manualReview: { text: "text-slate", mark: "mark-slate", label: "Reikia tėvų peržiūros" },
  wrong: { text: "text-honey-deep", mark: "mark-honey", label: "Reikia pataisyti" },
  right: { text: "text-leaf-deep", mark: "mark-leaf", label: "Atlikta ir teisinga" },
  done: { text: "text-slate", mark: "mark-slate", label: "Reikia peržiūros" },
} as const;

function resolveVerdict(submission: SubmissionView): Verdict {
  if (submission.aiError) return { kind: "error" };
  if (submission.aiDone === null) return { kind: "none" };
  if (submission.aiDone === false) return { kind: "notDone" };
  if (submission.aiUsedManualTask && !submission.aiManualTaskVerified && submission.aiCorrect === true) return { kind: "manualReview" };
  if (submission.aiNeedsClearerPhoto) return { kind: "needsClearerPhoto" };
  if (submission.aiCanVerifyCorrectness === false) return { kind: "needsTaskPhoto" };
  return { kind: "done", correct: submission.aiCorrect };
}

function styleFor(v: Verdict) {
  if (v.kind === "error") return styles.error;
  if (v.kind === "notDone") return styles.notDone;
  if (v.kind === "needsTaskPhoto") return styles.needsTaskPhoto;
  if (v.kind === "needsClearerPhoto") return styles.needsClearerPhoto;
  if (v.kind === "manualReview") return styles.manualReview;
  if (v.kind === "done" && v.correct === false) return styles.wrong;
  if (v.kind === "done" && v.correct === true) return styles.right;
  return styles.done;
}

function ProgressVerdict({ submission, compact }: { submission: SubmissionView; compact: boolean }) {
  const confirmed = submission.exercises.filter(item => item.status === "correct" || item.status === "incorrect");
  return <div className="mt-2">
    <span className="font-hand text-2xl text-ink">{progressLabel(submission.exercises)}</span>
    {!compact && confirmed.map(item => <p key={item.key} className="mt-1 text-sm text-ink-soft">
      {item.part} · {item.status === "correct" ? "Teisingai" : "Reikia pataisyti"}
    </p>)}
  </div>;
}

function verdictGlyph(style: ReturnType<typeof styleFor>) {
  if (style === styles.right) return "✓";
  if (style === styles.error) return "—";
  return style === styles.notDone ? "✗" : "△";
}

export function AiVerdict({
  submission,
  compact = false,
}: {
  submission: SubmissionView;
  compact?: boolean;
}) {
  const v = resolveVerdict(submission);
  if (submission.exercises.length && submission.aiCorrect !== true) return <ProgressVerdict submission={submission} compact={compact} />;
  if (v.kind === "none") return null;

  const s = styleFor(v);

  const glyph = verdictGlyph(s);

  if (compact) {
    return (
      <span className={`mark ${s.mark} font-hand text-xl leading-none ${s.text}`}>
        {glyph} {s.label}
      </span>
    );
  }

  return (
    <div className="mt-3">
      <span className={`mark ${s.mark} font-hand text-2xl leading-tight ${s.text}`}>
        {glyph} {s.label}
      </span>
      {submission.aiSummary && (
        <p className="font-hand mt-1.5 text-xl leading-snug text-ink-soft">{submission.aiSummary}</p>
      )}
      {submission.aiCorrect === false && (submission.aiGoodParts.length > 0 || submission.aiNeedsWork.length > 0) && (
        <div className="mt-3 grid gap-3 text-sm leading-relaxed sm:grid-cols-2">
          {submission.aiGoodParts.length > 0 && (
            <div>
              <p className="font-semibold text-leaf-deep">Pavyko</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-ink-soft">
                {submission.aiGoodParts.map((part) => <li key={part}>{part}</li>)}
              </ul>
            </div>
          )}
          {submission.aiNeedsWork.length > 0 && (
            <div>
              <p className="font-semibold text-honey-deep">Dar pasitikrink</p>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-ink-soft">
                {submission.aiNeedsWork.map((part) => <li key={part}>{part}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
      {submission.aiError && <p className="mt-1.5 text-sm text-ink-soft">Nepavyko įvertinti. Nuotraukos išsaugotos peržiūrai.</p>}
    </div>
  );
}
