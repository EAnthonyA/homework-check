"use client";

import { useEffect, useId, useRef } from "react";
import { ArrowRight, Check, CircleHelp, Pencil } from "lucide-react";
import type { CheckedPart } from "@/lib/homework-checklist";

export type RetryResult = {
  homeworkId: string;
  parts: CheckedPart[];
  completed: boolean;
};

const verdicts = {
  incorrect: { title: "Dar pataisyk!", label: "Reikia pataisyti", action: "Taisyti atsakymą", color: "bg-pen-deep", icon: Pencil },
  needs_input: { title: "Patikslink užduotį", label: "Reikia patikslinti", action: "Peržiūrėti užduotį", color: "bg-ink", icon: CircleHelp },
  error: { title: "Nepavyko patikrinti", label: "Liko nepatikrinta", action: "Grįžti prie užduoties", color: "bg-ink", icon: CircleHelp },
  correct: { title: "Teisingai!", label: "Teisingai", action: "Tęsti", color: "bg-leaf-deep", icon: Check },
};

function returnToExercise(result: RetryResult, part?: CheckedPart) {
  const card = document.querySelector<HTMLElement>(`[data-homework="${CSS.escape(result.homeworkId)}"]`);
  const row = part && card?.querySelector(`[data-exercise="${CSS.escape(part.id)}"]`);
  const field = part?.status === "needs_input" ? "textarea" : 'textarea[name="answer"]';
  const target = row?.querySelector<HTMLElement>(field) ?? row?.querySelector<HTMLElement>("[aria-pressed]")
    ?? card ?? document.getElementById("kid-homework-title");
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "center" });
}

export function RetryResultDialog({ result, dismiss }: { result: RetryResult; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const first = result.parts.find(part => part.status === "incorrect")
    ?? result.parts.find(part => part.status !== "correct");
  const { title, action, color, icon: Icon } = verdicts[first?.status ?? "correct"];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function close() {
    dialog.current?.close();
    dismiss();
    returnToExercise(result, first);
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-sm overflow-hidden rounded-card border border-ink bg-sheet p-0 text-ink shadow-2xl backdrop:bg-ink/75">
      <div className="flex max-h-[85dvh] flex-col">
        <header className={`flex shrink-0 items-center gap-3 px-5 py-5 text-sheet ${color}`}>
          <Icon size={34} strokeWidth={2.5} className="shrink-0" aria-hidden="true" />
          <h2 id={titleId} className="font-display text-3xl font-black leading-tight">
            {result.completed ? "Darbas atliktas!" : title}
          </h2>
        </header>
        <ul className="divide-y divide-rule overflow-y-auto overscroll-contain px-5">
          {result.parts.map(part => (
            <li key={part.id} className="space-y-1 break-words py-3">
              <strong>{part.name}</strong> · {verdicts[part.status].label}
              {part.hint && <p className="leading-snug">{part.hint}</p>}
            </li>
          ))}
        </ul>
        <footer className="shrink-0 border-t border-rule px-5 py-3">
          <button type="button" className="btn btn-primary w-full" onClick={close}>
            {action} <ArrowRight size={18} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </dialog>
  );
}
