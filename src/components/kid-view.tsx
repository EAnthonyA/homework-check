"use client";

import { useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { History } from "lucide-react";
import { formatDateHuman, vilniusDateString } from "@/lib/timezone";
import { TutorPanel } from "./tutor-panel";
import { Header } from "./header";
import { SubmissionEvidence } from "./submission-evidence";
import { HomeworkActions } from "./homework-actions";
import { HomeworkSections } from "./homework-sections";
import { AssessmentPreview } from "./assessment-preview";
import { MessagesPanel } from "./messages-panel";
import { focusRemark, RemarkAnnouncement, RemarksPanel } from "./remarks";
import { ConsultationsPanel } from "./consultations-panel";
import { LearningFollowup } from "./learning-followup";
import { TaskTextCorrection } from "./task-text-correction";
import { DashboardTabs, SwipeableDashboardPanels, type DashboardTab } from "./dashboard-tabs";
import { RetryResultDialog, type RetryResult } from "./retry-result-dialog";
import { ExerciseReview } from "./exercise-review";
import type { HomeworkItemView, SessionProp, SubmissionView, TodayResponse } from "./types";

export function KidView({ session }: { session: SessionProp }) {
  const [retryResult, setRetryResult] = useState<RetryResult | null>(null);
  const [notice, setNotice] = useState("");
  const [activeTab, setActiveTab] = useState<DashboardTab>("homework");
  const { data, isLoading, error } = useQuery<TodayResponse>({
    queryKey: ["homework", "today"],
    refetchInterval: query => query.state.data?.items.some(item => item.submissions.some(submission =>
      submission.checklist?.checking.length)) ? 1500 : query.state.data?.items.some(item => item.submissions.some(submission =>
        submission.checklist?.exercises.some(exercise => exercise.removalRequested))) ? 5000 : false,
    queryFn: async () => {
      const res = await fetch("/api/homework/today");
      if (!res.ok) throw new Error("failed to load homework");
      return res.json();
    },
  });

  return (
    <main className="flex flex-1 flex-col pb-10">
      <Header session={session} />
      <RemarkAnnouncement onOpen={(id) => {
        setActiveTab("remarks");
        focusRemark(id);
      }} />
      {retryResult && <RetryResultDialog result={retryResult} dismiss={() => setRetryResult(null)} />}
      <section className="px-5 pt-8">
        <p className="font-hand text-[1.35rem] leading-none text-pen-deep">{formatDateHuman(vilniusDateString())}</p>
        <div className="mt-2 flex items-start justify-between gap-3">
          <h1 id="kid-homework-title" tabIndex={-1} className="font-display text-[2rem] font-black leading-[1.05] tracking-tight text-ink">Mano namų darbai</h1>
          <Link href="/history" aria-label="Atliktų darbų istorija"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-rule bg-sheet text-ink">
            <History className="h-5 w-5" aria-hidden="true" />
          </Link>
        </div>
        <p className="mt-2.5 max-w-[38ch] text-[0.9375rem] leading-relaxed text-ink-soft">
          Atlik užduotis ir pateik savo sprendimų nuotraukas. Jei prireiks, gali paprašyti pagalbos.
        </p>
        {notice && <p role="status" className="mt-4 text-sm text-ink">{notice}</p>}
      </section>
      <div className="mt-7 px-5">
        <DashboardTabs active={activeTab} onChange={setActiveTab} panelId="kid-dashboard" includeTutor />
        <SwipeableDashboardPanels active={activeTab} onChange={setActiveTab} includeTutor>
        <div
          id="kid-dashboard-homework-panel"
          role="tabpanel"
          aria-labelledby="kid-dashboard-homework-tab"
          hidden={activeTab !== "homework"}
          className="mt-5 flex flex-col gap-5"
        >
        {isLoading && [0, 1].map((i) => (
          <div key={i} className="sheet p-5 pl-10" aria-label="Kraunama">
            <div className="skeleton h-6 w-32" /><div className="skeleton mt-3 h-4 w-full" />
            <div className="skeleton mt-4 h-11 w-full" />
          </div>
        ))}
        {error && <p role="alert" className="font-hand text-2xl text-pen-deep">✗ Įvyko klaida — atnaujink puslapį.</p>}
        {data?.items.length === 0 && (
          <div className="sheet anim-rise p-8 pl-10">
            <p className="font-hand text-3xl leading-none text-leaf-deep">Laisvadienis!</p>
            <p className="mt-2 text-ink-soft">Neatliktų namų darbų nėra. Gali ilsėtis. ✌</p>
          </div>
        )}
        {data && <HomeworkSections items={data.items} today={data.date}>{(item, i) => (
          <KidHomework key={item.id} item={item} index={i} today={data.date}
            mine={item.submissions.find(submission => submission.userId === session.id)} onResult={setNotice} onChecked={setRetryResult} />
        )}</HomeworkSections>}
        </div>
        <div
          id="kid-dashboard-remarks-panel"
          role="tabpanel"
          aria-labelledby="kid-dashboard-remarks-tab"
          hidden={activeTab !== "remarks"}
          className="mt-5"
        >
          <RemarksPanel />
        </div>
        <div id="kid-dashboard-tutor-panel" role="tabpanel" aria-labelledby="kid-dashboard-tutor-tab"
          hidden={activeTab !== "tutor"} className="mt-5">
          <TutorPanel />
        </div>
        <div
          id="kid-dashboard-assessments-panel"
          role="tabpanel"
          aria-labelledby="kid-dashboard-assessments-tab"
          hidden={activeTab !== "assessments"}
          className="mt-5"
        >
          <AssessmentPreview audience="kid" />
        </div>
        <div
          id="kid-dashboard-messages-panel"
          role="tabpanel"
          aria-labelledby="kid-dashboard-messages-tab"
          hidden={activeTab !== "messages"}
          className="mt-5"
        >
          <MessagesPanel />
        </div>
        <div
          id="kid-dashboard-consultations-panel"
          role="tabpanel"
          aria-labelledby="kid-dashboard-consultations-tab"
          hidden={activeTab !== "consultations"}
          className="mt-5"
        >
          <ConsultationsPanel />
        </div>
        </SwipeableDashboardPanels>
      </div>
    </main>
  );
}

function FeedbackHelp({ homeworkId, submission }: { homeworkId: string; submission: SubmissionView }) {
  if (submission.aiCorrect !== false || !submission.aiNeedsWork.length) return null;
  if (submission.exercises.some(item => item.attempt > 0)) return null;
  if (submission.exercises.length && !submission.exercises.some(item => item.status === "incorrect")) return null;
  return <>
    {!submission.checklist && <TaskTextCorrection homeworkId={homeworkId} submission={submission} />}
    <LearningFollowup homeworkId={homeworkId} submission={submission} />
  </>;
}

function KidHomework({ item, index, today, mine, onResult, onChecked }: {
  item: HomeworkItemView; index: number; today: string; mine?: SubmissionView; onResult: (message: string) => void;
  onChecked: (result: RetryResult) => void;
}) {
  const [closedRevision, setClosedRevision] = useState<number | null>(null);
  const checklist = mine?.checklist;
  const actions = <HomeworkActions homeworkId={item.id} description={item.description} replacing={Boolean(mine)}
    imagePaths={mine?.imagePaths ?? []} submissionKey={String(mine?.revision ?? "new")} onResult={onResult} />;

  function moveOn() {
    setClosedRevision(mine!.revision);
    const cards = Array.from(document.querySelectorAll<HTMLElement>("article[data-homework]"));
    const position = cards.findIndex(card => card.dataset.homework === item.id);
    const other = cards[position + 1] ?? cards.find(card => card.dataset.homework !== item.id);
    const target = other ?? document.getElementById("kid-homework-title");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }
  return (
    <article data-homework={item.id} tabIndex={-1} className="sheet anim-rise p-5 pl-10 pr-5"
      style={{ "--i": Math.min(index, 4) } as CSSProperties}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-display text-[1.35rem] font-bold leading-snug text-ink">{item.subject}</h3>
        <span className="font-hand text-xl text-honey-deep">{mine ? "Pateikta ✓" : "Neatlikta ✎"}</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-ink-soft">{item.description}</p>
      <p className={`font-hand mt-2.5 text-xl leading-tight ${item.dueDate < today ? "text-pen-deep" : "text-ink-soft"}`}>
        Atlikti iki {formatDateHuman(item.dueDate)}
      </p>
      {mine && checklist ? <div className="mt-4 border-t border-dashed border-rule pt-3">
        {closedRevision === mine.revision
          ? <button className="btn btn-outline" onClick={() => setClosedRevision(null)}>Peržiūrėti patikrintas dalis</button>
          : <ExerciseReview key={mine.revision} homeworkId={item.id} revision={mine.revision} checklist={checklist}
              onChecked={(parts, completed) => onChecked({ homeworkId: item.id, parts, completed })}
              schoolNote={[item.description, item.details].filter(Boolean).join(" ")}
              helpRequest={item.helpRequests.find(request => request.userId === mine.userId)} onContinue={moveOn}
              onComplete={() => onResult("Visos užduoties dalys patikrintos. Darbas išsaugotas istorijoje.")} />}
        <details className="mt-4 text-sm text-ink-soft">
          <summary className="cursor-pointer py-2">Pateikimas ir kiti veiksmai</summary>
          <SubmissionEvidence submission={mine} photosOnly />
          <FeedbackHelp homeworkId={item.id} submission={mine} />
          {actions}
        </details>
      </div> : <>
        {mine && <div className="mt-4 border-t border-dashed border-rule pt-4">
          <SubmissionEvidence submission={mine} />
          <FeedbackHelp homeworkId={item.id} submission={mine} />
        </div>}
        {actions}
      </>}
    </article>
  );
}
