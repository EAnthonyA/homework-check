"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Sparkles } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Remark, RemarkKind, RemarksResponse } from "@/lib/remarks";
import { addDays, formatDateHuman, vilniusDateString, weekStart } from "@/lib/timezone";

const queryKey = ["remarks"] as const;
const privateRoutes = new Set(["/dashboard", "/kid", "/history", "/messages", "/quality", "/settings"]);
const labels: Record<RemarkKind, string> = {
  praise: "Pagyrimas",
  concern: "Pastaba",
  info: "Informacija",
  unknown: "Įrašas",
};

export function useRemarks(enabled = true, refetchInterval?: number) {
  return useQuery({
    queryKey,
    enabled,
    refetchInterval,
    queryFn: async (): Promise<RemarksResponse> => {
      const response = await fetch("/api/remarks");
      if (!response.ok) throw new Error("failed to load remarks");
      return response.json();
    },
  });
}

export function RemarkTheme() {
  const onPrivatePage = privateRoutes.has(usePathname());
  const { data } = useRemarks(onPrivatePage, 60_000);
  const mood = onPrivatePage ? data?.mood : null;

  useEffect(() => {
    if (!mood) return;
    const html = document.documentElement;
    html.dataset.remarkMood = mood;
    return () => { delete html.dataset.remarkMood; };
  }, [mood]);

  return null;
}

export function RemarkAnnouncement({ onOpen }: { onOpen: (id: string) => void }) {
  const client = useQueryClient();
  const { data } = useRemarks();
  const candidate = data?.announcement;
  const attempted = useRef<string | null>(null);
  const [shown, setShown] = useState<RemarksResponse["announcement"]>(null);
  const { mutate: claim } = useMutation({
    retry: 1,
    mutationFn: async (item: NonNullable<RemarksResponse["announcement"]>) => {
      const response = await fetch(`/api/remarks/${item.id}/announce`, { method: "POST" });
      if (!response.ok) throw new Error("failed to claim announcement");
      return (await response.json()).claimed === true;
    },
    onSuccess: (claimed, item) => {
      if (claimed) setShown(item);
    },
  });

  useEffect(() => {
    if (!candidate || shown || attempted.current === candidate.id) return;
    attempted.current = candidate.id;
    claim(candidate);
  }, [candidate, claim, shown]);

  if (!shown) return null;

  return (
    <RemarkSplash
      item={shown}
      onClose={() => {
        setShown(null);
        void client.invalidateQueries({ queryKey });
      }}
      onOpen={() => onOpen(shown.id)}
    />
  );
}

function RemarkSplash({ item, onClose, onOpen }: {
  item: NonNullable<RemarksResponse["announcement"]>;
  onClose: () => void;
  onOpen: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const praise = item.kind === "praise";

  useEffect(() => {
    const element = dialog.current;
    const html = document.documentElement;
    element?.showModal();
    html.dataset.remarkSplash = item.kind;
    return () => {
      delete html.dataset.remarkSplash;
    };
  }, [item.kind]);

  return (
    <dialog
      ref={dialog}
      className="remark-splash"
      data-kind={item.kind}
      aria-labelledby="remark-splash-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="remark-splash-content">
        <p className="remark-splash-label">{labels[item.kind]}</p>
        <h2 id="remark-splash-title" className="remark-stamp">
          {praise && <Sparkles className="remark-sparkle" aria-hidden="true" />}
          {praise ? "Šaunu!" : "Oi… pastaba!"}
        </h2>
        <div className="remark-splash-details">
          <p className="text-sm leading-snug">{[item.subject, item.teacher].filter(Boolean).join(" · ")}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="btn remark-splash-open" onClick={() => {
              onClose();
              onOpen();
            }}>
              {praise ? "Peržiūrėti pagyrimą" : "Peržiūrėti pastabą"}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" className="btn remark-splash-later" onClick={onClose}>Vėliau</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

export function focusRemark(id: string) {
  requestAnimationFrame(() => document.getElementById(`remark-${id}`)?.focus());
}

export function RemarksPanel({ showWeekFilter = false }: { showWeekFilter?: boolean }) {
  const [thisWeek, setThisWeek] = useState(false);
  const { data, isLoading, isError } = useRemarks();
  const client = useQueryClient();
  const markRead = useMutation({
    mutationFn: async (id: string) => {
      const response = await fetch(`/api/remarks/${id}/read`, { method: "POST" });
      if (!response.ok) throw new Error("failed to mark remark as read");
    },
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });

  const items = thisWeek ? remarksThisWeek(data?.items ?? []) : data?.items;

  return (
    <section className="flex flex-col gap-3" aria-label="Pagyrimai ir pastabos">
      {showWeekFilter && (
        <button
          type="button"
          className="btn btn-outline self-start aria-pressed:border-pen aria-pressed:text-pen-deep"
          aria-pressed={thisWeek}
          onClick={() => setThisWeek((active) => !active)}
        >
          Šią savaitę
        </button>
      )}
      {isLoading && <p role="status" className="text-ink-soft">Kraunami pagyrimai ir pastabos…</p>}
      {isError && <p role="alert" className="text-pen-deep">Nepavyko įkelti pagyrimų ir pastabų.</p>}
      {markRead.isError && <p role="alert" className="text-pen-deep">Nepavyko pažymėti perskaitytu. Bandykite dar kartą.</p>}
      {data && items?.length === 0 && (
        <p className="sheet p-5 pl-10 text-ink-soft">
          {thisWeek ? "Šią savaitę įrašų nėra." : "Kol kas nėra pagyrimų ar pastabų."}
        </p>
      )}
      {items?.map((item) => (
        <RemarkCard key={item.id} item={item} pending={markRead.isPending} onRead={() => markRead.mutate(item.id)} />
      ))}
    </section>
  );
}

function remarksThisWeek(items: Remark[]): Remark[] {
  const start = weekStart(vilniusDateString());
  const end = addDays(start, 7);
  return items.filter(({ occurredAt }) => {
    const date = occurredAt.slice(0, 10);
    return date >= start && date < end;
  });
}

function RemarkCard({ item, pending, onRead }: { item: Remark; pending: boolean; onRead: () => void }) {
  const [date, time] = item.occurredAt.split(" ");

  return (
    <article id={`remark-${item.id}`} tabIndex={-1} className="sheet remark-card p-5 pl-10" data-kind={item.kind}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="remark-kind text-xs font-bold tracking-wider uppercase">{labels[item.kind]}</p>
        <time dateTime={`${date}T${time}`} className="text-xs text-ink-soft">
          {formatDateHuman(date)} · {time.slice(0, 5)}
        </time>
      </div>
      <h2 className="font-display mt-2 text-xl font-bold leading-tight text-ink">{item.subject || labels[item.kind]}</h2>
      {item.teacher && <p className="mt-1 text-sm text-ink-soft">{item.teacher}</p>}
      <p className="mt-3 wrap-break-word text-ink">{item.body}</p>
      {!item.read && (
        <button type="button" className="btn btn-outline mt-4 w-full" disabled={pending} onClick={onRead}>
          <Check className="h-4 w-4" aria-hidden="true" />
          Pažymėti perskaitytu
        </button>
      )}
    </article>
  );
}
