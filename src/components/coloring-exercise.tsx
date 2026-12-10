"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { coloringWords, UNMARKED, type ColoringTask, type MarkColor, type WordMark } from "@/lib/coloring-task";
import type { ChecklistExercise } from "@/lib/homework-checklist";
import { ExerciseStatus } from "./checklist-progress";

export type ColoringExerciseItem = ChecklistExercise & { coloring: ColoringTask };

type Sentence = {
  exercise: ColoringExerciseItem;
  marks: ColoringTask["marks"];
  checking: boolean;
  selected: boolean;
  disabled: boolean;
};

const highlighter: Record<MarkColor, string> = {
  geltona: "#f6df76",
  oranžinė: "#fdba83",
  žalia: "#b5dd99",
  mėlyna: "#aed6f5",
  raudona: "#f4a8a2",
  rožinė: "#f3b9db",
  violetinė: "#d8c0f1",
  ruda: "#d4b29a",
  pilka: "#d0d0cc",
  juoda: "#a9a7af",
};

function Swatch({ color }: { color: MarkColor }) {
  return <span aria-hidden="true" className="size-3.5 shrink-0 rounded-sm border border-ink/20" style={{ backgroundColor: highlighter[color] }} />;
}

function markLabel(mark: WordMark | null) {
  if (mark === null) return "spalva neaiški";
  return mark === UNMARKED ? "be spalvos" : mark;
}

function SentenceWords({ row, active, onWord }: {
  row: Sentence;
  active?: number;
  onWord: (index: number, element: HTMLButtonElement) => void;
}) {
  const { sentence } = row.exercise.coloring;
  const words = coloringWords(sentence);
  const interactive = row.exercise.status !== "correct";

  return (
    <p className="text-[1.0625rem] leading-9 text-ink">
      {sentence.slice(0, words[0]?.index)}
      {words.map(([word], index) => {
        const start = words[index].index;
        const following = sentence.slice(start + word.length, words[index + 1]?.index ?? sentence.length);
        const punctuation = following.trimEnd();
        const mark = row.marks[index];
        const style = mark && mark !== UNMARKED ? { backgroundColor: highlighter[mark] } : undefined;
        const highlight = { className: "rounded-[3px] px-0.5 [box-decoration-break:clone]", style };

        return (
          <Fragment key={start}>
            <span className="inline-block">
              {interactive ? (
                <button type="button" className="min-h-11 min-w-11 cursor-pointer rounded-md px-0.5 text-left hover:bg-paper aria-pressed:bg-paper"
                  aria-label={`${word}, ${markLabel(mark)}`} aria-pressed={active === index} disabled={row.disabled || row.checking}
                  onClick={event => onWord(index, event.currentTarget)}>
                  <span {...highlight} className={highlight.className + (mark === null ? " underline decoration-dotted underline-offset-4" : "")}>{word}</span>
                  {punctuation}
                </button>
              ) : <><span {...highlight}>{word}</span>{punctuation}</>}
            </span>
            {following.slice(punctuation.length)}
          </Fragment>
        );
      })}
    </p>
  );
}

function ColorPicker({ word, legend, selected, choose, close }: {
  word: string;
  legend: ColoringTask["legend"];
  selected: WordMark | null;
  choose: (mark: WordMark) => void;
  close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = panel.current;
    const target = root?.querySelector<HTMLButtonElement>("[aria-pressed='true']")
      ?? root?.querySelector<HTMLButtonElement>("button[data-mark]");
    target?.focus({ preventScroll: true });
  }, []);

  return (
    <div ref={panel} role="group" aria-label={`Žodžio „${word}“ spalva`}
      onKeyDown={event => { if (event.key === "Escape") close(); }}
      className="my-2 rounded-lg border border-rule bg-paper px-3 pb-3 pt-1">
      <div className="flex items-center justify-between gap-2">
        <p className="break-words text-sm text-ink">Spalva žodžiui <strong>„{word}“</strong></p>
        <button type="button" className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-sheet"
          onClick={close} aria-label="Uždaryti spalvų pasirinkimą"><X size={18} aria-hidden="true" /></button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {legend.map(({ color }) => (
          <button key={color} type="button" data-mark={color} aria-pressed={color === selected}
            className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-rule bg-sheet px-3 text-sm font-bold text-ink capitalize hover:border-ink-soft aria-pressed:border-ink"
            onClick={() => choose(color)}>
            <Swatch color={color} />{color}
          </button>
        ))}
        <button type="button" data-mark={UNMARKED} aria-pressed={selected === UNMARKED}
          className="min-h-11 cursor-pointer rounded-md border border-rule bg-sheet px-3 text-sm font-bold text-ink hover:border-ink-soft aria-pressed:border-ink"
          onClick={() => choose(UNMARKED)}>Be spalvos</button>
      </div>
    </div>
  );
}

export function ColoringExercise({ name, sentences, change, toggle, fieldPrefix }: {
  name: string;
  sentences: Sentence[];
  change: (id: string, marks: ColoringTask["marks"]) => void;
  toggle: (id: string) => void;
  fieldPrefix: string;
}) {
  const [active, setActive] = useState<{ id: string; index: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const legend = sentences[0].exercise.coloring.legend;
  const editable = sentences.some(row => row.exercise.status !== "correct");

  function close() {
    setActive(null);
    trigger.current?.focus();
  }

  function select(row: Sentence, index: number, mark: WordMark) {
    change(row.exercise.id, row.marks.map((value, position) => position === index ? mark : value));
    close();
  }

  return (
    <li className="min-w-0 py-3">
      <h5 className="font-display text-lg font-bold text-ink">{name}</h5>
      {editable && <p className="mt-1 text-sm text-ink-soft">Paspausk žodį ir parink spalvą.</p>}
      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm text-ink" aria-label="Spalvų reikšmės">
        {legend.map(({ color, label }) => (
          <li key={color} className="inline-flex items-center gap-1.5">
            <Swatch color={color} /><span className="sr-only">{color} – </span>{label}
          </li>
        ))}
      </ul>
      <ol className="mt-2 divide-y divide-rule">
        {sentences.map(row => (
          <ColoringSentence key={row.exercise.id} row={row} number={row.exercise.name.match(/\.(\d+)$/u)?.[1]}
            fieldId={fieldPrefix + row.exercise.id} active={active?.id === row.exercise.id ? active.index : undefined}
            onWord={(position, element) => { trigger.current = element; setActive({ id: row.exercise.id, index: position }); }}
            choose={(position, mark) => select(row, position, mark)} close={close} toggle={() => toggle(row.exercise.id)} />
        ))}
      </ol>
    </li>
  );
}

function ColoringSentence({ row, number, fieldId, active, onWord, choose, close, toggle }: {
  row: Sentence;
  number?: string;
  fieldId: string;
  active?: number;
  onWord: (index: number, element: HTMLButtonElement) => void;
  choose: (index: number, mark: WordMark) => void;
  close: () => void;
  toggle: () => void;
}) {
  const { exercise } = row;
  const word = active === undefined ? undefined : coloringWords(exercise.coloring.sentence)[active]?.[0];

  return (
    <li data-exercise={exercise.id} id={fieldId} tabIndex={-1} className="flex scroll-mt-5 items-baseline gap-2 py-2">
      {number !== undefined && <span className="shrink-0 text-sm font-bold text-ink-soft">{number}.</span>}
      <div className="min-w-0 flex-1">
        <SentenceWords row={row} active={active} onWord={onWord} />
        {active !== undefined && word && !row.disabled && exercise.status !== "correct" && (
          <ColorPicker key={active} word={word} legend={exercise.coloring.legend} selected={row.marks[active]}
            choose={mark => choose(active, mark)} close={close} />
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <ExerciseStatus exercise={exercise} checking={row.checking} />
          {exercise.status !== "correct" && (
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
              <input type="checkbox" className="size-5 accent-pen-deep" checked={row.selected}
                onChange={toggle} disabled={row.checking || row.disabled} />
              Tikrinti<span className="sr-only"> · {exercise.name}</span>
            </label>
          )}
        </div>
        {exercise.hint && <p className="mt-1 text-sm text-ink-soft">{exercise.hint}</p>}
      </div>
    </li>
  );
}
