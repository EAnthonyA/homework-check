"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Camera } from "lucide-react";
import { asksForThreeIntegers, nextExercise, printedChoices, progressLabel, type ExerciseResult } from "@/lib/exercise-progress";
import type { SubmissionView } from "./types";

function PrintedChoices({ item, select, disabled }: { item: ExerciseResult; select: (value: string) => void; disabled: boolean }) {
  if (item.action !== "clarify") return null;
  const choices = printedChoices(item.question);
  if (!choices.length) return null;
  return <div className="flex flex-wrap gap-2">
    {choices.map(choice => <button key={choice} type="button" className="btn btn-outline"
      disabled={disabled} onClick={() => select(choice)}>{choice}</button>)}
  </div>;
}

function PhotoLabel({ item, photo }: { item: ExerciseResult; photo: File | null }) {
  if (photo) return photo.name;
  return item.action === "photo" ? "Įkelk šios dalies sąlygos nuotrauką iš arčiau" : "Arba pridėk šios dalies nuotrauką";
}

function answerLabel(item: ExerciseResult) {
  if (item.action === "revise") return "Pataisytas atsakymas";
  if (asksForThreeIntegers(item.question)) {
    return "Įrašyk tris galutinius skaičius iš savo sąsiuvinio. Perbrauktus praleisk.";
  }

  return "Ką parašei?";
}

function RetryForm({ item, submit, pending }: {
  item: ExerciseResult; submit: (form: FormData) => void; pending: boolean;
}) {
  const [answer, setAnswer] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const acceptsText = item.action === "revise" || item.action === "clarify";

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const form = new FormData();
    if (photo) form.set("photo", photo);
    else if (answer.trim()) form.set("answer", answer.trim());
    submit(form);
  }
  return (
    <form onSubmit={onSubmit} className="mt-3 space-y-3">
      {item.action === "recheck" && <p className="text-sm text-ink-soft">Patikrinsime šią dalį pagal jau pateiktas nuotraukas.</p>}
      {item.hint && <p className="text-sm leading-relaxed text-ink">{item.hint}</p>}
      {item.question && <p className="break-words border-l-2 border-rule pl-3 text-sm text-ink-soft">{item.question}</p>}
      {acceptsText && !photo && <label className="block text-sm font-semibold text-ink">
        {answerLabel(item)}
        <input value={answer} maxLength={500} onChange={event => setAnswer(event.target.value)} disabled={pending}
          className="mt-1.5 block min-h-11 w-full rounded-lg border border-rule bg-sheet px-3 text-base font-normal" />
      </label>}
      {!photo && <PrintedChoices item={item} select={setAnswer} disabled={pending} />}
      {item.action !== "recheck" && <label className="relative flex min-h-11 cursor-pointer items-center gap-2 text-sm text-ink-soft focus-within:ring-2">
        <Camera size={17} aria-hidden="true" />
        <PhotoLabel item={item} photo={photo} />
        <input type="file" accept="image/*" disabled={pending} className="absolute inset-0 w-full cursor-pointer opacity-0"
          onChange={event => setPhoto(event.target.files?.[0] ?? null)} />
      </label>}
      {photo && <button className="text-sm text-pen-deep underline" type="button" disabled={pending}
        onClick={() => setPhoto(null)}>Pašalinti nuotrauką</button>}
      <button type="submit" className="btn btn-primary w-full" disabled={pending || (item.action !== "recheck" && !photo && !answer.trim())}>
        {pending ? "Tikrinama…" : "Patikrinti šią dalį"}
      </button>
    </form>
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

export function ExerciseReview({ homeworkId, submission, helpRequest, onContinue, onComplete }: {
  homeworkId: string; submission: SubmissionView; helpRequest?: { part: string; question: string }; onContinue: () => void; onComplete: () => void;
}) {
  const queryClient = useQueryClient();
  const next = nextExercise(submission.exercises);
  const correct = submission.exercises.filter(item => item.status === "correct");
  const unresolved = submission.exercises.filter(item => item.retry === "inconclusive").map(item => item.part);
  const retry = useMutation({
    mutationFn: async (form: FormData) => {
      if (!next) return;
      form.set("key", next.key);
      form.set("revision", String(submission.revision));
      form.set("attempt", String(next.attempt + 1));
      const response = await fetch(`/api/homework/${homeworkId}/exercise-retry`, { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Patikrinti nepavyko.");
      if (body.completed) onComplete();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["homework"] }),
  });
  return (
    <section aria-label="Užduoties dalių vertinimas" className="mt-2">
      <h4 className="font-hand text-3xl leading-tight text-ink">{progressLabel(submission.exercises)}</h4>
      {correct.length > 0 && <p className="mt-2 flex items-baseline gap-2 text-sm text-leaf-deep">
        <Check size={16} className="shrink-0 self-start" aria-hidden="true" />
        <span><strong>Teisingai atlikai</strong> · {correct.map(item => item.part).join(", ")}</span>
      </p>}
      {next && (
        <div className="mt-4 border-t border-dashed border-rule pt-3">
          <p className="font-display text-lg font-bold text-ink">{next.part}</p>
          {next.retry === "pending" ? <p role="status" className="mt-2 text-sm text-ink-soft">Tikrinama ši dalis…</p>
            : <RetryForm key={next.key + "-" + next.attempt} item={next} pending={retry.isPending} submit={form => retry.mutate(form)} />}
          {retry.isError && <p role="alert" className="mt-2 text-sm text-pen-deep">{retry.error.message}</p>}
        </div>
      )}
      {unresolved.length > 0 && (
        <UnresolvedExercises homeworkId={homeworkId} parts={unresolved} existingRequest={helpRequest} onContinue={onContinue} />
      )}
      {!next && !unresolved.length && (
        <div className="mt-4">
          <p role="status" className="text-sm text-ink">Patikrintos dalys išsaugotos. Gali tęsti.</p>
          <button type="button" onClick={onContinue} className="btn btn-primary mt-3 w-full">Grįžti prie kitų darbų</button>
        </div>
      )}
    </section>
  );
}
