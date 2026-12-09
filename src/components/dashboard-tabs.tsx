"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode, type TouchEvent } from "react";
import type { AssessmentsResponse, MessagesResponse, TodayResponse } from "./types";
import { useRemarks } from "./remarks";

export type DashboardTab = "homework" | "remarks" | "tutor" | "assessments" | "messages" | "consultations";

const TAB_ORDER: DashboardTab[] = ["homework", "remarks", "tutor", "assessments", "messages", "consultations"];

export function SwipeableDashboardPanels({
  active,
  onChange,
  children,
  includeTutor = false,
}: {
  active: DashboardTab;
  onChange: (tab: DashboardTab) => void;
  children: ReactNode;
  includeTutor?: boolean;
}) {
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (event.touches.length !== 1 || target.closest("button, a, input, textarea, select, label")) return;
    const touch = event.touches[0];
    touchStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || event.changedTouches.length !== 1) return;

    const end = event.changedTouches[0];
    const horizontal = end.clientX - start.x;
    const vertical = end.clientY - start.y;
    if (Math.abs(horizontal) < 64 || Math.abs(horizontal) < Math.abs(vertical) * 1.5) return;
    const order = includeTutor ? TAB_ORDER : TAB_ORDER.filter(tab => tab !== "tutor");
    const current = order.indexOf(active);
    if (horizontal < 0 && current < order.length - 1) onChange(order[current + 1]);
    if (horizontal > 0 && current > 0) onChange(order[current - 1]);
  }

  return (
    <div
      className="touch-pan-y"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => { touchStart.current = null; }}
    >
      {children}
    </div>
  );
}

export function DashboardTabs({
  active,
  onChange,
  panelId,
  includeTutor = false,
}: {
  active: DashboardTab;
  onChange: (tab: DashboardTab) => void;
  panelId: string;
  includeTutor?: boolean;
}) {
  const tabRefs = useRef<Partial<Record<DashboardTab, HTMLButtonElement | null>>>({});
  const remarks = useRemarks();
  const homework = useQuery<TodayResponse>({
    queryKey: ["homework", "today"],
    staleTime: 30_000,
    retry: 1,
    queryFn: async () => {
      const response = await fetch("/api/homework/today");
      if (!response.ok) throw new Error("failed to load homework");
      return response.json();
    },
  });
  const assessments = useQuery<AssessmentsResponse>({
    queryKey: ["assessments", "upcoming"],
    staleTime: 30_000,
    retry: 1,
    queryFn: async () => {
      const response = await fetch("/api/assessments/upcoming");
      if (!response.ok) throw new Error("failed to load assessments");
      return response.json();
    },
  });
  const messages = useQuery<MessagesResponse>({
    queryKey: ["messages"],
    staleTime: 30_000,
    retry: 1,
    queryFn: async () => {
      const response = await fetch("/api/messages");
      if (!response.ok) throw new Error("failed to load messages");
      return response.json();
    },
  });

  const tabs: Array<{ id: DashboardTab; label: string; count: number | undefined }> = [
    { id: "homework", label: "Namų darbai", count: homework.data?.items.length },
    { id: "remarks", label: "Pagyrimai ir pastabos", count: remarks.data?.unreadCount || undefined },
    ...(includeTutor ? [{ id: "tutor" as const, label: "Korepetitorius", count: undefined }] : []),
    { id: "assessments", label: "Atsiskaitymai", count: assessments.data?.items.length },
    { id: "messages", label: "Pranešimai", count: messages.data?.items.length },
    { id: "consultations", label: "Konsultacijos", count: undefined },
  ];

  useEffect(() => {
    tabRefs.current[active]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  return (
    <div role="tablist" aria-label="Mokyklos informacija" className="flex gap-5 overflow-x-auto border-b border-rule">
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            ref={(element) => { tabRefs.current[tab.id] = element; }}
            id={`${panelId}-${tab.id}-tab`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${panelId}-${tab.id}-panel`}
            onClick={() => onChange(tab.id)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 pb-2.5 text-[0.9375rem] font-semibold transition-colors ${
              selected
                ? "border-pen text-ink"
                : "border-transparent text-ink-faint hover:border-rule hover:text-ink-soft"
            }`}
          >
            {tab.label}{tab.count === undefined ? "" : ` (${tab.count})`}
          </button>
        );
      })}
    </div>
  );
}
