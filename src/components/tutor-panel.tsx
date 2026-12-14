"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import Markdown from "react-markdown";
import { TUTOR_SUBJECTS, type TutorSubject, type TutorTurn } from "@/lib/tutor";
import { TextArea } from "./ui/text-field";

export function TutorPanel() {
  const [subject, setSubject] = useState<TutorSubject | null>(null);
  const [conversations, setConversations] = useState<Partial<Record<TutorSubject, TutorTurn[]>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<TutorSubject, string>>>({});
  const [conversationIds, setConversationIds] = useState<Partial<Record<TutorSubject, string>>>({});
  const send = useMutation({
    mutationFn: async (input: { subject: TutorSubject; question: string; history: TutorTurn[]; conversationId?: string }) => {
      const response = await fetch("/api/tutor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Nepavyko išsiųsti klausimo.");
      return { ...input, guidance: result.guidance as string, conversationId: result.conversationId as string };
    },
    onSuccess: ({ subject: current, question, guidance, conversationId }) => {
      setConversations((previous) => ({ ...previous, [current]: [...(previous[current] ?? []), { question, guidance }] }));
      setConversationIds((previous) => ({ ...previous, [current]: conversationId }));
      setDrafts((previous) => ({ ...previous, [current]: "" }));
    },
  });

  if (!subject) return (
    <section aria-label="Pasirink dalyką">
      <h2 className="font-display text-2xl font-bold text-ink">Ką norėtum geriau suprasti?</h2>
      <p className="mt-2 text-sm text-ink-soft">Pasirink dalyką ir paklausk apie tau neaiškią temą.</p>
      <div className="mt-5 divide-y divide-rule border-y border-rule">
        {(Object.entries(TUTOR_SUBJECTS) as [TutorSubject, string][]).map(([id, label]) => (
          <button key={id} type="button" onClick={() => { send.reset(); setSubject(id); }}
            className="flex min-h-14 w-full items-center justify-between px-1 text-left font-semibold text-ink hover:text-pen-deep">
            {label}<span aria-hidden="true" className="text-xl text-pen">→</span>
          </button>
        ))}
      </div>
    </section>
  );

  const turns = conversations[subject] ?? [];
  const draft = drafts[subject] ?? "";
  return (
    <section aria-label={`Korepetitorius: ${TUTOR_SUBJECTS[subject]}`}>
      <button type="button" disabled={send.isPending} className="min-h-11 text-sm font-semibold text-pen-deep disabled:opacity-50" onClick={() => { send.reset(); setSubject(null); }}>
        ← Keisti dalyką
      </button>
      <h2 className="font-display mt-2 text-2xl font-bold text-ink">{TUTOR_SUBJECTS[subject]}</h2>
      <p className="mt-2 text-sm text-ink-soft">Paklausk apie temą, kurią nori suprasti. Mokysimės kartu.</p>
      <div className="mt-5 space-y-3" aria-live="polite">
        {turns.map((turn, index) => (
          <div key={index}>
            <p className="ml-6 rounded-lg bg-sheet p-3 text-sm text-ink"><strong>Tu: </strong>{turn.question}</p>
            <div className="mr-4 mt-2 rounded-lg bg-honey/10 p-3 text-sm leading-relaxed text-ink">
              <strong>Korepetitorius:</strong>
              <div className="mt-1 space-y-2 break-words [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:my-1 [&_a]:text-pen-deep [&_a]:underline">
                <Markdown>{turn.guidance}</Markdown>
              </div>
            </div>
          </div>
        ))}
        {send.isPending && <p role="status" className="text-sm text-ink-soft">Galvoju…</p>}
      </div>
      <form className="mt-5" onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && !send.isPending) send.mutate({ subject, question: draft.trim(), history: turns.slice(-8), conversationId: conversationIds[subject] });
      }}>
        <label htmlFor="tutor-question" className="text-sm font-semibold text-ink">Tavo klausimas</label>
        <TextArea id="tutor-question" className="mt-2 min-h-20" maxLength={600} value={draft} disabled={send.isPending}
          onChange={(event) => setDrafts((previous) => ({ ...previous, [subject]: event.target.value }))} placeholder="Parašyk čia…" />
        {send.error && <p role="alert" className="mt-2 text-sm text-pen-deep">{send.error.message}</p>}
        <button className="btn btn-primary mt-3 w-full" disabled={send.isPending || !draft.trim()}>Siųsti</button>
      </form>
      <p className="mt-3 text-xs text-ink-soft">Atnaujinus puslapį pokalbis dingsta.</p>
    </section>
  );
}
