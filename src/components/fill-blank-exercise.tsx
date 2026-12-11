import { Fragment } from "react";
import { Pencil } from "lucide-react";
import { blankSegments, MAX_BLANK_ANSWER, MAX_BLANKS } from "@/lib/fill-blanks";
import { MAX_EXERCISE_QUESTION } from "@/lib/homework-checklist";

function sentenceStart(question: string, name: string) {
  const number = name.match(/\d+\.(\d+)$/u)?.[1];
  if (!number) return 0;

  const marker = question.match(new RegExp(`\\s${number}[.)]\\s`, "u"));
  if (!marker?.index) return 0;

  const firstBlank = question.indexOf("___");
  return marker.index < firstBlank ? marker.index + 1 : 0;
}

export function blankPrompt(question: string, name: string) {
  const start = sentenceStart(question, name);
  return { instruction: question.slice(0, start).trim(), sentence: question.slice(start) };
}

export function FillBlankExercise({ fieldId, name, question, original, answers, hint, confirmed, editing, showInstruction, setEditing, changeQuestion, changeAnswers }: {
  fieldId: string;
  name: string;
  question: string;
  original: string;
  answers: string[];
  hint: string;
  confirmed: boolean;
  editing: boolean;
  showInstruction: boolean;
  setEditing: (editing: boolean) => void;
  changeQuestion: (question: string) => void;
  changeAnswers: (answers: string[]) => void;
}) {
  const { instruction, sentence } = blankPrompt(question, name);
  const segments = blankSegments(sentence);
  const valid = segments.length === answers.length + 1;

  return (
    <div id={fieldId} tabIndex={-1} className="space-y-2 pb-3 scroll-mt-5">
      {showInstruction && instruction && <p className="text-sm font-semibold text-ink-soft">{instruction}</p>}
      {valid && (
        <p className="break-words text-base leading-loose text-ink">
          {segments.map((segment, index) => (
            <Fragment key={index}>
              {index > 0 && (
                <input type="text" name="blankAnswer" aria-label={`${name}, ${index} tarpas`}
                  aria-describedby={hint ? fieldId + "-hint" : undefined}
                  className="field-sizing-content my-0.5 min-h-11 min-w-24 max-w-full rounded-t-md border-b-2 border-pen bg-paper px-2 font-semibold leading-normal text-pen-deep focus-visible:outline-2 focus-visible:outline-pen-deep"
                  value={answers[index - 1]} maxLength={MAX_BLANK_ANSWER} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
                  required onChange={event => changeAnswers(answers.with(index - 1, event.target.value))} />
              )}
              {segment}
            </Fragment>
          ))}
        </p>
      )}
      {hint && (
        <p id={fieldId + "-hint"} className="rounded-lg border border-rule bg-paper px-3 py-2 text-sm text-ink">
          <strong className="text-pen-deep">Užuomina.</strong> {hint}
        </p>
      )}
      {editing ? (
        <label className="block text-sm font-semibold text-ink">
          Pataisyk sąlygą pagal knygą. Tarpus žymėk _____.
          <span className="mt-1 block font-normal text-ink-soft">Jei pakeisi tarpų skaičių, įrašyk atsakymus iš naujo.</span>
          <textarea className="mt-1.5 min-h-24 w-full rounded-lg border border-rule bg-sheet px-3 py-2 text-base font-normal"
            value={question} maxLength={MAX_EXERCISE_QUESTION} required onChange={event => changeQuestion(event.target.value)} />
          {!valid && <span className="block text-pen-deep">Pažymėk bent vieną tarpą. Daugiausia galima pažymėti {MAX_BLANKS}.</span>}
        </label>
      ) : (
        <button type="button" className="inline-flex min-h-11 items-center gap-2 text-left text-xs font-semibold text-pen-deep underline underline-offset-2"
          onClick={() => setEditing(true)}>
          <Pencil size={15} aria-hidden="true" />
          {confirmed ? "Pataisyti perskaitytą sąlygą" : "Patikrink sąlygą pagal knygą"}
        </button>
      )}
      {!valid && !editing && <p className="text-sm text-pen-deep">Patikrink, kur sakinyje yra tarpai.</p>}
      {editing && (
        <div className="flex flex-wrap gap-x-4">
          <button type="button" className="min-h-11 text-xs font-semibold text-pen-deep underline underline-offset-2 disabled:opacity-50"
            onClick={() => setEditing(false)} disabled={!valid}>Baigti redaguoti sąlygą</button>
          {question !== original && (
            <button type="button" className="min-h-11 text-xs font-semibold text-pen-deep underline underline-offset-2"
              onClick={() => changeQuestion(original)}>Grąžinti perskaitytą sąlygą</button>
          )}
        </div>
      )}
    </div>
  );
}
