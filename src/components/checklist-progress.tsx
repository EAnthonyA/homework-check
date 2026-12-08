import { Check, Circle, CircleAlert, Loader2, PencilLine } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ChecklistExercise, ChecklistView } from "@/lib/homework-checklist";

const status = {
  correct: { label: "Atlikta", icon: Check, color: "text-leaf-deep" },
  incorrect: { label: "Reikia pataisyti", icon: PencilLine, color: "text-pen-deep" },
  needs_input: { label: "Dar nepatikrinta", icon: Circle, color: "text-ink-soft" },
  error: { label: "Patikrinti nepavyko", icon: CircleAlert, color: "text-honey-deep" },
};

export function ExerciseStatus({ exercise, checking }: { exercise: ChecklistExercise; checking: boolean }) {
  const { label, icon: Icon, color } = checking
    ? { label: "Tikrinama…", icon: Loader2, color: "text-ink-soft" }
    : status[exercise.status];

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${color}`}>
      <Icon aria-hidden="true" size={14} className={checking ? "motion-safe:animate-spin" : undefined} />
      {label}
    </span>
  );
}

export function ChecklistProgress({ checklist }: { checklist: ChecklistView }) {
  const done = checklist.exercises.filter(exercise => exercise.status === "correct").length;
  const total = checklist.exercises.length;
  const label = total ? `${done} iš ${total} atlikta` : "Reikia papildyti sąrašą";

  return (
    <div className="space-y-1">
      <h4 className="font-hand text-3xl leading-tight text-ink" role="status">{label}</h4>
      {total > 0 && (
        <progress value={done} max={total} aria-label={label}
          className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-rule [&::-moz-progress-bar]:bg-leaf-deep [&::-webkit-progress-bar]:bg-rule [&::-webkit-progress-value]:bg-leaf-deep" />
      )}
    </div>
  );
}

function ExerciseSource({ exercise }: { exercise: ChecklistExercise }) {
  const source = exercise.checkedBy === "photos" ? "Iš nuotraukų" : "Iš įrašyto atsakymo";

  return (
    <div className="mt-1 text-xs text-ink-soft">
      {exercise.checkedBy && <p>{source}</p>}
      {exercise.questionCorrection && <p className="break-words">Mokinys patikslino sąlygą: {exercise.questionCorrection}</p>}
      {exercise.answer && <p className="break-words">Įrašytas atsakymas: {exercise.answer}</p>}
    </div>
  );
}

function RemovalDecision({ homeworkId, userId, revision, version, exercise }: {
  homeworkId: string; userId: string; revision: number; version: number; exercise: ChecklistExercise;
}) {
  const cache = useQueryClient();
  const decision = useMutation({
    mutationFn: async (approve: boolean) => {
      const response = await fetch(`/api/homework/${homeworkId}/checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, revision, version, exerciseId: exercise.id, approve }),
      });
      if (!response.ok) throw new Error("Nepavyko išsaugoti sprendimo. Atnaujinkite puslapį.");
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ["homework"] }),
  });

  return (
    <div className="mt-2">
      <p className="text-sm text-ink">Vaikas prašo pašalinti šią dalį.</p>
      {(exercise.questionCorrection || exercise.question) && (
        <p className="mt-1 break-words text-sm text-ink-soft">{exercise.questionCorrection || exercise.question}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn btn-outline" disabled={decision.isPending} onClick={() => decision.mutate(true)}>Pašalinti</button>
        <button type="button" className="btn btn-outline" disabled={decision.isPending} onClick={() => decision.mutate(false)}>Palikti</button>
      </div>
      {decision.error && <p role="alert" className="mt-2 text-sm text-pen-deep">{decision.error.message}</p>}
    </div>
  );
}

export function SavedChecklist({ checklist, homeworkId, userId, revision }: {
  checklist: ChecklistView; homeworkId?: string; userId: string; revision: number;
}) {
  return (
    <details className="mt-3 border-t border-dashed border-rule pt-3" open>
      <summary className="cursor-pointer rounded-sm marker:text-pen">
        <span className="ml-1 font-semibold text-ink">Užduoties dalys</span>
      </summary>
      <div className="mt-2">
        <ChecklistProgress checklist={checklist} />
        {checklist.scope === "unconfirmed" && <p className="mt-2 text-sm text-ink-soft">Sąrašas dar nepatvirtintas.</p>}
        <ol className="mt-2 divide-y divide-rule">
          {checklist.exercises.map(exercise => (
            <li key={exercise.id} className="py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <span className="min-w-0 break-words text-sm font-semibold text-ink">{exercise.name}</span>
                <ExerciseStatus exercise={exercise} checking={checklist.checking.includes(exercise.id)} />
              </div>
              <ExerciseSource exercise={exercise} />
              {exercise.removalRequested && (homeworkId
                ? <RemovalDecision homeworkId={homeworkId} userId={userId} revision={revision} version={checklist.version} exercise={exercise} />
                : <p className="mt-1 text-xs text-honey-deep">Laukiama tėvų sprendimo dėl pašalinimo.</p>)}
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}
