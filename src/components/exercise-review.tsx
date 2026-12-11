"use client";

import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, Pencil, Plus, X } from "lucide-react";
import { MAX_EXERCISE_ANSWER, MAX_EXERCISE_QUESTION, MAX_TEXT_CHECKS, type CheckedPart, type ChecklistExercise, type ChecklistView } from "@/lib/homework-checklist";
import { printedChoices } from "@/lib/exercise-progress";
import type { ColoringTask, WordMark } from "@/lib/coloring-task";
import { ChecklistProgress, ExerciseStatus } from "./checklist-progress";
import { ColoringExercise, type ColoringExerciseItem } from "./coloring-exercise";
import { blankSegments, MAX_BLANK_ANSWER } from "@/lib/fill-blanks";
import { blankPrompt, FillBlankExercise } from "./fill-blank-exercise";

type Changes = { added: string[]; removed: string[]; confirm: boolean };
type Draft = { answer?: string; question?: string; editing?: boolean; marks?: ColoringTask["marks"]; blankAnswers?: string[] };
type Retry = { id: string; answer: string; questionOverride?: string } | { id: string; marks: WordMark[] }
  | { id: string; blankAnswers: string[]; questionOverride?: string };
type MutationResult = { completed: boolean; parts?: CheckedPart[] };

function currentQuestion(exercise: ChecklistExercise, draft: Draft) {
  return draft.question ?? exercise.proposedQuestion ?? exercise.questionCorrection ?? exercise.question;
}

function questionNeedsInput(exercise: ChecklistExercise) {
  return Boolean(exercise.proposedQuestion) || (!exercise.questionCorrection && !exercise.questionConfirmed);
}

function isColoringExercise(exercise: ChecklistExercise): exercise is ColoringExerciseItem {
  return Boolean(exercise.coloring && exercise.questionConfirmed && !exercise.questionCorrection && !exercise.proposedQuestion);
}

function hasBlankFields(exercise: ChecklistExercise) {
  return !exercise.wordColoring
    && (exercise.blankAnswers !== undefined || blankSegments(currentQuestion(exercise, {})).length > 0);
}

function blankValues(exercise: ChecklistExercise, draft: Draft) {
  const count = blankSegments(currentQuestion(exercise, draft)).slice(1).length;
  const savedCount = blankSegments(currentQuestion(exercise, {})).slice(1).length;
  if (draft.blankAnswers?.length === count) return draft.blankAnswers;

  return Array.from({ length: count }, (_, index) => {
    if (count !== savedCount) return "";
    if (exercise.blankAnswers) return exercise.blankAnswers[index] ?? "";

    return count === 1 ? exercise.answer.slice(0, MAX_BLANK_ANSWER) : "";
  });
}

function toRetry(exercise: ChecklistExercise, draft: Draft): Retry | null {
  if (isColoringExercise(exercise)) {
    const marks = draft.marks ?? exercise.coloring.marks;
    const confirmed = marks.filter(mark => mark !== null);
    return confirmed.length === marks.length ? { id: exercise.id, marks: confirmed } : null;
  }

  const question = currentQuestion(exercise, draft).trim();
  const questionOverride = draft.editing || draft.question !== undefined || questionNeedsInput(exercise) ? question : undefined;
  if (hasBlankFields(exercise)) {
    const blankAnswers = blankValues(exercise, draft).map(answer => answer.trim());
    if (!blankAnswers.length || blankAnswers.includes("")) return null;

    return { id: exercise.id, blankAnswers, questionOverride };
  }

  return { id: exercise.id, answer: (draft.answer ?? exercise.answer).trim(), questionOverride };
}

async function changeChecklist(homeworkId: string, method: "PATCH" | "POST", body: object) {
  const response = await fetch(`/api/homework/${homeworkId}/checklist`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "Nepavyko išsaugoti. Bandyk dar kartą.");

  return result as MutationResult;
}

type FieldsProps = {
  fieldId: string;
  exercise: ChecklistExercise;
  draft: Draft;
  change: (draft: Draft) => void;
};

function ReviewFields({ showInstruction, ...props }: FieldsProps & { showInstruction: boolean }) {
  const { exercise, draft, change, fieldId } = props;
  if (!hasBlankFields(exercise)) return <ExerciseFields {...props} />;

  const question = currentQuestion(exercise, draft);
  const answers = blankValues(exercise, draft);

  function changeQuestion(value: string) {
    const count = blankSegments(value).slice(1).length;
    const blankAnswers = count === answers.length ? answers : Array<string>(count).fill("");
    change({ question: value, blankAnswers, editing: true });
  }

  return <FillBlankExercise fieldId={fieldId} name={exercise.name} answers={answers} hint={exercise.hint}
    question={question} original={exercise.questionCorrection ?? exercise.question}
    showInstruction={showInstruction}
    confirmed={!questionNeedsInput(exercise)} editing={draft.editing ?? Boolean(exercise.proposedQuestion || !answers.length)}
    setEditing={editing => change({ editing })} changeQuestion={changeQuestion}
    changeAnswers={blankAnswers => change({ blankAnswers })} />;
}

function ExerciseFields({ exercise, draft, change, fieldId }: FieldsProps) {
  const question = currentQuestion(exercise, draft);
  const editing = draft.editing || questionNeedsInput(exercise);
  const choices = questionNeedsInput(exercise) ? [] : printedChoices(question);

  return (
    <div className="space-y-2 pb-3">
      {editing ? (
        <label className="block text-sm font-semibold text-ink">
          {exercise.question || exercise.questionCorrection
            ? "Patikrink ir, jei reikia, pataisyk sąlygą"
            : "Įrašyk visą užduoties sąlygą"}
          {exercise.wordColoring && (
            <span className="mt-1 block font-normal text-ink-soft">
              Sąlygoje nurodyk, ką reiškia kiekviena spalva.
            </span>
          )}
          <textarea className="field-sizing-content rounded-lg border border-rule bg-sheet px-3 py-2 mt-1.5 min-h-24 max-h-64 w-full text-base font-normal" value={question} required
            maxLength={MAX_EXERCISE_QUESTION} onChange={event => change({ question: event.target.value })} />
        </label>
      ) : (
        <>
          <p className="break-words text-sm leading-relaxed text-ink">{question}</p>
          <button type="button" className="inline-flex min-h-11 items-center gap-2 text-left text-xs font-semibold text-pen-deep underline underline-offset-2"
            onClick={() => change({ editing: true })}>
            <Pencil size={15} aria-hidden="true" />
            AI blogai perskaitė užduotį? Spausk čia pataisyti.
          </button>
        </>
      )}
      <div id={fieldId} tabIndex={-1} className="scroll-mt-5">
        {exercise.hint && (
          <aside id={fieldId + "-hint"} className="rounded-lg border border-rule bg-paper px-3 py-2.5 text-ink">
            <h4 className="text-sm font-bold text-pen-deep">Užuomina · {exercise.name}</h4>
            <p className="mt-1 break-words leading-snug">{exercise.hint}</p>
          </aside>
        )}
        <label className="mt-2 block text-sm font-semibold text-ink">
          Tavo atsakymas
          {exercise.wordColoring && (
            <span className="mt-1 block font-normal text-ink-soft">
              Parašyk, kuriuos šio sakinio žodžius pažymėjai kiekviena spalva.
            </span>
          )}
          <textarea
            name="answer"
            aria-describedby={exercise.hint ? fieldId + "-hint" : undefined}
            className="mt-1.5 min-h-16 w-full rounded-lg border border-rule bg-sheet px-3 py-2 text-base font-normal"
            value={draft.answer ?? exercise.answer}
            required
            maxLength={MAX_EXERCISE_ANSWER}
            onChange={event => change({ answer: event.target.value })}
          />
        </label>
      </div>
      {choices.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {choices.map(choice => <button key={choice} type="button" className="btn btn-outline"
            onClick={() => change({ answer: choice })}>{choice}</button>)}
        </div>
      )}
    </div>
  );
}

function ExerciseRow({ exercise, selected, checking, atLimit, toggle, draft, change, fieldPrefix, next, showInstruction }: {
  fieldPrefix: string;
  next?: ChecklistExercise;
  exercise: ChecklistExercise;
  selected: boolean;
  checking: boolean;
  atLimit: boolean;
  toggle: () => void;
  draft: Draft;
  change: (draft: Draft) => void;
  showInstruction: boolean;
}) {
  const done = exercise.status === "correct";

  return (
    <li data-exercise={exercise.id} className="min-w-0">
      <label className={`flex min-h-14 items-center gap-2.5 py-2 ${done ? "" : "cursor-pointer"}`}>
        {done ? <span className="w-5 shrink-0" /> : (
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-pen-deep" checked={selected}
            onChange={toggle} disabled={checking || (atLimit && !selected)} />
        )}
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold text-ink">{exercise.name}</span>
          <ExerciseStatus exercise={exercise} checking={checking} />
        </span>
      </label>
      {selected && !done && <ReviewFields exercise={exercise} draft={draft} change={change}
        fieldId={fieldPrefix + exercise.id} showInstruction={showInstruction} />}
      {next && (
        <a href={"#" + fieldPrefix + next.id}
          className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-bold text-pen-deep underline underline-offset-2">
          <ArrowDown size={16} aria-hidden="true" /> Toliau · {next.name}
        </a>
      )}
    </li>
  );
}

type ReviewGroup =
  | { kind: "exercise"; exercise: ChecklistExercise }
  | { kind: "coloring"; name: string; key: string; exercises: ColoringExerciseItem[] };

function reviewGroups(exercises: ChecklistExercise[]) {
  const groups: ReviewGroup[] = [];
  for (const exercise of exercises) {
    if (!isColoringExercise(exercise)) {
      groups.push({ kind: "exercise", exercise });
      continue;
    }

    const name = exercise.name.replace(/(\d)\.\d+$/u, "$1");
    const key = name + JSON.stringify(exercise.coloring.legend);
    const previous = groups.at(-1);
    if (previous?.kind === "coloring" && previous.key === key) {
      previous.exercises.push(exercise);
    } else {
      groups.push({ kind: "coloring", name, key, exercises: [exercise] });
    }
  }
  return groups;
}

function sharedBlankInstruction(first: ChecklistExercise | undefined, second: ChecklistExercise, drafts: Record<string, Draft>) {
  if (!first || ![first, second].every(hasBlankFields)) return false;

  const family = (row: ChecklistExercise) => row.name.match(/^(.*\d)\.\d+$/u)?.[1];
  if (!family(first) || family(first) !== family(second)) return false;

  const prompt = (row: ChecklistExercise) => blankPrompt(currentQuestion(row, drafts[row.id] ?? {}), row.name).instruction;
  const instruction = prompt(first);
  return Boolean(instruction && instruction === prompt(second));
}

function ExerciseRows({ exercises, selected, checking, drafts, fieldPrefix, toggle, change, color }: {
  exercises: ChecklistExercise[];
  selected: ChecklistExercise[];
  checking: string[];
  drafts: Record<string, Draft>;
  fieldPrefix: string;
  toggle: (id: string) => void;
  change: (id: string, draft: Draft) => void;
  color: (id: string, marks: ColoringTask["marks"]) => void;
}) {
  const selectedIds = new Set(selected.map(exercise => exercise.id));
  const atLimit = selected.length >= MAX_TEXT_CHECKS;
  const next = new Map(selected.map((exercise, index) => [exercise.id, selected[index + 1]]));
  const previous = new Map(selected.map((exercise, index) => [exercise.id, selected[index - 1]]));

  return (
    <ol className="divide-y divide-rule">
      {reviewGroups(exercises).map(group => {
        if (group.kind === "coloring") {
          const sentences = group.exercises.map(exercise => ({
            exercise,
            marks: drafts[exercise.id]?.marks ?? exercise.coloring.marks,
            checking: checking.includes(exercise.id),
            selected: selectedIds.has(exercise.id),
            disabled: atLimit && !selectedIds.has(exercise.id),
          }));
          return <ColoringExercise key={group.exercises[0].id} name={group.name} sentences={sentences}
            change={color} toggle={toggle} fieldPrefix={fieldPrefix} />;
        }

        const { exercise } = group;
        const nextExercise = next.get(exercise.id);
        const sameInstruction = nextExercise && sharedBlankInstruction(exercise, nextExercise, drafts);
        return <ExerciseRow key={exercise.id} fieldPrefix={fieldPrefix} next={sameInstruction ? undefined : nextExercise} exercise={exercise}
          showInstruction={!sharedBlankInstruction(previous.get(exercise.id), exercise, drafts)}
          selected={selectedIds.has(exercise.id)} checking={checking.includes(exercise.id)} atLimit={atLimit}
          toggle={() => toggle(exercise.id)} draft={drafts[exercise.id] ?? {}}
          change={draft => change(exercise.id, draft)} />;
      })}
    </ol>
  );
}

function ListEditor({ checklist, schoolNote, pending, edit }: {
  checklist: ChecklistView;
  schoolNote: string;
  pending: boolean;
  edit: (changes: Changes, onSaved?: () => void) => void;
}) {
  const [name, setName] = useState("");
  const suggestions = checklist.exercises;

  function add(event: FormEvent) {
    event.preventDefault();
    edit({ added: [name.trim()], removed: [], confirm: false }, () => setName(""));
  }

  return (
    <details className="rounded-lg bg-paper px-3 py-1 text-sm text-ink" open={checklist.exercises.length === 0 || undefined}>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Ar sąraše yra visos dalys?</summary>
      <div className="space-y-3 pb-3">
        <p className="break-words text-ink-soft">{schoolNote}</p>
        {checklist.scope === "unconfirmed" && <form className="flex items-end gap-2" onSubmit={add}>
          <label className="min-w-0 flex-1 text-xs font-semibold">
            Trūkstama dalis
            <input className="rounded-lg border border-rule bg-sheet px-3 py-2 mt-1 block min-h-11 w-full text-base font-normal" value={name}
              placeholder="Pvz., p. 21, 33b" required maxLength={99} onChange={event => setName(event.target.value)} />
          </label>
          <button type="submit" className="btn btn-outline px-3" disabled={pending || !name.trim()} aria-label="Pridėti dalį">
            <Plus aria-hidden="true" size={18} />
          </button>
        </form>}
        {suggestions.length > 0 && (
          <details>
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-pen-deep">
              Pastebėjai sąraše užduotį, kurios tau neuždavė? Spausk čia.
            </summary>
            <ul className="divide-y divide-rule">
              {suggestions.map(exercise => (
                <li key={exercise.id}>
                  <button type="button" disabled={pending || exercise.removalRequested} onClick={() => edit({ added: [], removed: [exercise.id], confirm: false })}
                    className="flex min-h-11 w-full items-center gap-2 text-left text-xs font-semibold text-pen-deep">
                    <X size={15} aria-hidden="true" /> {exercise.removalRequested ? `Laukiama tėvų sprendimo · ${exercise.name}` : `Paprašyti pašalinti ${exercise.name}`}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {checklist.scope === "unconfirmed" && <button type="button" disabled={pending || !checklist.exercises.length} className="btn btn-outline w-full"
          onClick={() => edit({ added: [], removed: [], confirm: true })}>Patvirtinti, kad sąrašas pilnas</button>}
      </div>
    </details>
  );
}

function ConfirmCompletedList({ schoolNote, pending, confirm }: {
  schoolNote: string;
  pending: boolean;
  confirm: () => void;
}) {
  return (
    <div role="status" className="space-y-2 rounded-lg bg-paper p-3 text-sm text-ink">
      <p className="font-semibold">Visos sąrašo dalys patikrintos. Ar tai visas namų darbas?</p>
      <p className="break-words text-ink-soft">{schoolNote}</p>
      <p className="text-ink-soft">Jei trūksta dalių, pridėk jas žemiau.</p>
      <button type="button" className="btn btn-primary w-full" disabled={pending} onClick={confirm}>
        Taip, visas darbas atliktas
      </button>
    </div>
  );
}

function UnresolvedExercises({ homeworkId, parts, existingRequest, onContinue }: {
  homeworkId: string;
  parts: string[];
  existingRequest?: { part: string; question: string };
  onContinue: () => void;
}) {
  const cache = useQueryClient();
  const savedParts = existingRequest?.part.split(", ").filter(Boolean) ?? [];
  const missingParts = parts.filter(part => !savedParts.includes(part));
  const requested = Boolean(existingRequest && missingParts.length === 0);
  const updatedParts = [...savedParts, ...missingParts].join(", ");
  const request = useMutation({
    mutationFn: async () => {
      if (updatedParts.length > 600) throw new Error("Per daug dalių. Paprašyk tėvų peržiūrėti darbą.");
      const response = await fetch(`/api/homework/${homeworkId}/help-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ part: updatedParts, question: existingRequest?.question || "AI nepavyko patikrinti. Peržiūrėkite šias dalis." }),
      });
      if (!response.ok) throw new Error("Nepavyko paprašyti pagalbos. Bandyk dar kartą.");
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: ["homework"] }),
  });

  return (
    <div className="mt-4 border-t border-dashed border-rule pt-3">
      <p role="status" className="text-sm text-ink">Liko nepatikrinta · {parts.join(", ")}</p>
      {requested
        ? <p className="mt-2 text-sm text-leaf-deep">Pagalbos prašymas matomas tėvams.</p>
        : <button type="button" className="btn btn-outline mt-3 w-full"
            disabled={request.isPending} onClick={() => request.mutate()}>
              {existingRequest ? "Atnaujinti pagalbos prašymą" : "Paprašyti tėvų peržiūrėti"}
            </button>}
      {request.isError && <p role="alert" className="mt-2 text-sm text-pen-deep">{request.error.message}</p>}
      <button type="button" onClick={onContinue} className="mt-2 min-h-11 text-sm text-ink-soft underline">
        Grįžti prie kitų darbų
      </button>
    </div>
  );
}

function RetryButton({ count, pending, sticky, incompleteColoring, incompleteBlanks }: {
  count: number;
  pending: boolean;
  sticky: boolean;
  incompleteColoring: boolean;
  incompleteBlanks: boolean;
}) {
  return (
    <div className={sticky ? "sticky bottom-2 z-10 rounded-card border border-rule bg-sheet p-2" : undefined}>
      <button type="submit" className="btn btn-primary w-full" disabled={incompleteColoring || incompleteBlanks}>
        {pending ? "Tikrinama…" : count === 1 ? "Patikrinti šią dalį" : `Patikrinti pasirinktas dalis (${count})`}
      </button>
      {incompleteColoring && <p className="mt-2 text-sm text-ink-soft">Patikslink visus neaiškiai pažymėtus pasirinkto sakinio žodžius.</p>}
      {incompleteBlanks && <p className="mt-2 text-sm text-ink-soft">Užpildyk visus pasirinktų sakinių tarpus.</p>}
    </div>
  );
}

export function ExerciseReview({ homeworkId, revision, checklist, schoolNote, helpRequest, onContinue, onComplete, onChecked }: {
  homeworkId: string;
  revision: number;
  checklist: ChecklistView;
  schoolNote: string;
  helpRequest?: { part: string; question: string };
  onContinue: () => void;
  onComplete: () => void;
  onChecked: (parts: CheckedPart[], completed: boolean) => void;
}) {
  const fieldPrefix = useId() + "-answer-";
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const queryClient = useQueryClient();
  const selected = checklist.exercises.filter(exercise => exercise.status !== "correct" && selectedIds.includes(exercise.id));
  const retries = selected.map(exercise => toRetry(exercise, drafts[exercise.id] ?? {}));
  const incomplete = retries.includes(null);
  const incompleteBlanks = selected.some((exercise, index) => retries[index] === null && !isColoringExercise(exercise));
  const incompleteColoring = selected.some((exercise, index) => retries[index] === null && isColoringExercise(exercise));
  const inlineSelected = selected.some(exercise => isColoringExercise(exercise) || hasBlankFields(exercise));
  const pendingParts = checklist.checking;

  async function settled(result?: MutationResult) {
    if (result?.completed) onComplete();
    await queryClient.invalidateQueries({ queryKey: ["homework"] });
    if (result?.parts) onChecked(result.parts, result.completed);
  }

  const version = { revision, version: checklist.version };
  const mutation = useMutation({
    mutationFn: (command: { method: "PATCH" | "POST"; data: object }) =>
      changeChecklist(homeworkId, command.method, { ...version, ...command.data }),
    onSettled: result => settled(result),
  });
  const pending = mutation.isPending || pendingParts.length > 0;
  const atLimit = selected.length >= MAX_TEXT_CHECKS;
  const needsCompletionConfirmation = checklist.scope === "unconfirmed" && checklist.exercises.length > 0
    && checklist.exercises.every(exercise => exercise.status === "correct" && !exercise.removalRequested);

  function toggle(id: string) {
    setSelectedIds(current => current.includes(id)
      ? current.filter(key => key !== id)
      : [...current.filter(key => selected.some(exercise => exercise.id === key)), id]);
  }

  function retry(event: FormEvent) {
    event.preventDefault();
    if (!retries.length || pending || incomplete) return;

    mutation.mutate({ method: "POST", data: { requestId: crypto.randomUUID(), exercises: retries } });
  }

  function changeDraft(id: string, draft: Draft) {
    setDrafts(current => ({ ...current, [id]: { ...current[id], ...draft } }));
  }

  function changeColoring(id: string, marks: ColoringTask["marks"]) {
    changeDraft(id, { marks });
    if (!selectedIds.includes(id)) toggle(id);
  }

  function edit(changes: Changes, onSaved?: () => void) {
    mutation.mutate({ method: "PATCH", data: changes }, { onSuccess: onSaved });
  }

  if (checklist.assignmentChanged) {
    return <p role="status" className="text-sm text-ink">Mokytojo užduotis pasikeitė. Pateik nuotraukas iš naujo.</p>;
  }

  return (
    <section aria-label="Užduoties dalių vertinimas" className="mt-2 space-y-3">
      <ChecklistProgress checklist={checklist} />
      {needsCompletionConfirmation && (
        <ConfirmCompletedList schoolNote={schoolNote} pending={pending}
          confirm={() => edit({ added: [], removed: [], confirm: true })} />
      )}
      <ListEditor checklist={checklist} schoolNote={schoolNote} pending={pending} edit={edit} />
      <form onSubmit={retry}>
        <fieldset disabled={pending} className="min-w-0">
          <legend className="sr-only">Pasirink dalis, kurias nori patikrinti</legend>
          <ExerciseRows exercises={checklist.exercises} selected={selected} checking={pendingParts} drafts={drafts}
            fieldPrefix={fieldPrefix} toggle={toggle} change={changeDraft} color={changeColoring} />
          {atLimit && <p className="mb-2 text-xs text-ink-soft">Vienu metu galima patikrinti iki {MAX_TEXT_CHECKS} dalių.</p>}
          {selected.length > 0 && (
            <RetryButton count={selected.length} pending={pending} sticky={inlineSelected}
              incompleteColoring={incompleteColoring} incompleteBlanks={incompleteBlanks} />
          )}
        </fieldset>
      </form>
      {pending && <p role="status" className="text-sm text-ink-soft">Išsaugoma ir tikrinama…</p>}
      {mutation.error && <p role="alert" className="text-sm text-pen-deep">{mutation.error.message}</p>}
      {checklist.exercises.some(exercise => exercise.status !== "correct") && (
        <details className="text-sm text-ink-soft">
          <summary className="min-h-11 cursor-pointer py-3">Reikia pagalbos?</summary>
          <UnresolvedExercises homeworkId={homeworkId} parts={checklist.exercises.filter(exercise => exercise.status !== "correct").map(exercise => exercise.name)}
            existingRequest={helpRequest} onContinue={onContinue} />
        </details>
      )}
    </section>
  );
}
