import { z } from "zod";
import { evaluateTypedExercises, isAiConfigured } from "@/lib/ai";
import { getSession } from "@/lib/auth";
import { MAX_EXERCISES, RETRY_BUDGET_MS } from "@/lib/exercise-progress";
import {
  type CheckedPart, type ChecklistExercise, editChecklist, isNumericSubpartFragment, MAX_EXERCISE_ANSWER, MAX_EXERCISE_QUESTION, MAX_TEXT_CHECKS,
} from "@/lib/homework-checklist";
import { formatColoringAnswer, WORD_MARKS, type WordMark } from "@/lib/coloring-task";
import { blankSegments, MAX_BLANK_ANSWER, MAX_BLANKS } from "@/lib/fill-blanks";
import {
  claimTextCheck, commitChecklistEdit, decideChecklistRemoval, finishTextCheck, getChecklist,
  getHomeworkById, getSubmission, getTextCheck, type ChecklistMutation, type TypedAnswer,
} from "@/lib/repo";
import { sanitizeFreeText } from "@/lib/sanitize";
import { submissionView } from "@/lib/submission-view";

const text = (length: number) => z.string().max(length)
  .transform(value => sanitizeFreeText(value, length)).pipe(z.string().min(1));

const revision = z.object({
  revision: z.number().int().positive(),
  version: z.number().int().nonnegative(),
});

const editRequest = revision.extend({
  added: z.array(text(99)).max(MAX_EXERCISES),
  removed: z.array(text(120)).max(MAX_EXERCISES),
  confirm: z.boolean(),
});

const retryPart = z.union([
  z.strictObject({ id: text(120), marks: z.array(z.enum(WORD_MARKS)).min(1).max(100) }),
  z.strictObject({ id: text(120), blankAnswers: z.array(text(MAX_BLANK_ANSWER)).min(1).max(MAX_BLANKS),
    questionOverride: text(MAX_EXERCISE_QUESTION).optional() }),
  z.strictObject({ id: text(120), answer: text(MAX_EXERCISE_ANSWER), questionOverride: text(MAX_EXERCISE_QUESTION).optional() }),
]);

const retryRequest = revision.extend({ requestId: z.uuid(), exercises: z.array(retryPart).min(1).max(MAX_TEXT_CHECKS) });

type RetryRequest = z.infer<typeof retryRequest>;
type Context = RouteContext<"/api/homework/[id]/checklist">;

function error(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

function conflict() {
  return error("Darbo būsena pasikeitė. Peržiūrėk naujausias užduoties dalis ir bandyk dar kartą.", 409);
}

async function currentSubmission({ params }: Context) {
  const session = await getSession();
  if (!session) return error("Prisijunk, kad galėtum tęsti.", 401);
  if (session.role !== "kid") return error("Tik mokinys gali taisyti savo darbą.", 403);

  const { id } = await params;
  const homework = getHomeworkById(id);
  const submission = getSubmission(session.id, id);
  if (!homework || !submission) return error("Darbo pateikimas nerastas.", 404);

  return { homework, submission };
}

function getState(current: Exclude<Awaited<ReturnType<typeof currentSubmission>>, Response>, input: z.infer<typeof revision>) {
  const { homework, submission } = current;
  if (homework.done_at || submission.revision !== input.revision) return conflict();

  const checklist = submissionView(submission, false, homework).checklist;
  if (checklist?.assignmentChanged) {
    return error("Pasikeitė mokytojo užduotis. Pateik nuotraukas iš naujo.", 409);
  }

  if (!checklist || checklist.version !== input.version) return conflict();

  // Keep view-only presence and pending fields out of persisted data.
  return { ...current, checklist: {
    version: checklist.version, scope: checklist.scope, exercises: checklist.exercises,
    numberedLayout: checklist.numberedLayout,
  } };
}

export async function PATCH(request: Request, ctx: Context) {
  const current = await currentSubmission(ctx);
  if (current instanceof Response) return current;

  const input = editRequest.safeParse(await request.json().catch(() => null));
  if (!input.success) return error("Patikrink užduočių sąrašą.");

  const state = getState(current, input.data);
  if (state instanceof Response) return state;

  const { added, removed, confirm } = input.data;
  if (state.checklist.scope !== "unconfirmed" && (added.length > 0 || confirm)) return conflict();

  const updated = editChecklist(state.checklist, added, removed, confirm);
  if (!updated) return error("Patikrink, ar sąraše yra visos privalomos dalys ir nėra pasikartojimų.");

  const result = commitChecklistEdit(state, updated);
  return result ? Response.json(result) : conflict();
}

const decisionRequest = revision.extend({
  userId: text(200),
  exerciseId: text(120),
  approve: z.boolean(),
});

export async function PUT(request: Request, ctx: Context) {
  const session = await getSession();
  if (!session) return error("Prisijunk, kad galėtum tęsti.", 401);
  if (session.role !== "parent") return error("Tik tėvai gali peržiūrėti prašymą.", 403);

  const input = decisionRequest.safeParse(await request.json().catch(() => null));
  if (!input.success) return error("Patikrink prašymą.");
  const { id } = await ctx.params;
  const homework = getHomeworkById(id);
  const submission = getSubmission(input.data.userId, id);
  if (!homework || !submission) return error("Darbo pateikimas nerastas.", 404);

  const state = getState({ homework, submission }, input.data);
  if (state instanceof Response) return state;
  const result = decideChecklistRemoval(state, input.data.exerciseId, input.data.approve);
  return result ? Response.json(result) : conflict();
}

function typedAnswers(state: ChecklistMutation, exercises: RetryRequest["exercises"]): TypedAnswer[] | Response | null {
  const answered = new Set<string>();
  const inputs: TypedAnswer[] = [];

  for (const input of exercises) {
    const exercise = state.checklist.exercises.find(item => item.id === input.id);
    if (!exercise || exercise.status === "correct" || answered.has(input.id)) return null;

    const answer = retryAnswer(exercise, input);
    if (!answer || answer instanceof Response) return answer;
    answered.add(input.id);
    inputs.push(answer);
  }

  return inputs;
}

function retryAnswer(exercise: ChecklistExercise, input: RetryRequest["exercises"][number]) {
  if ("marks" in input) return coloringAnswer(exercise, input.marks);
  if (!("blankAnswers" in input)) return textAnswer(exercise, input);

  const { id, blankAnswers, questionOverride } = input;
  const answer = textAnswer(exercise, { id, answer: blankAnswers.join(" | "), questionOverride });
  if (!answer || answer instanceof Response) return answer;

  const original = exercise.questionCorrection ?? exercise.question;
  if (exercise.wordColoring || [original, answer.question].some(question => blankSegments(question).length !== blankAnswers.length + 1)) {
    return error("Įrašyk po vieną atsakymą į kiekvieną sakinio tarpą.");
  }

  return { ...answer, blankAnswers };
}

function coloringAnswer(exercise: ChecklistExercise, marks: WordMark[]): TypedAnswer | Response {
  const { coloring, question, id } = exercise;
  if (!coloring || !exercise.questionConfirmed || exercise.questionCorrection || exercise.proposedQuestion
    || marks.length !== coloring.marks.length) {
    return error("Peržiūrėk sakinį ir patikslink visų neaiškių žodžių žymėjimą.");
  }

  return { id, question, answer: formatColoringAnswer(coloring.sentence, marks), marks, corrected: false };
}

function textAnswer(exercise: ChecklistExercise, { id, answer, questionOverride }: {
  id: string; answer: string; questionOverride?: string;
}): TypedAnswer | Response | null {
  const original = exercise.question;
  if (isNumericSubpartFragment(id, original)) {
    return error("Nematyti visos šios dalies sąlygos. Pateik nuotrauką, kurioje matosi ir bendra užduoties sąlyga.");
  }

  const question = questionOverride ?? exercise.questionCorrection ?? (exercise.questionConfirmed ? original : "");
  if (!question) return null;

  const corrected = question !== original;
  return { id, question, answer, corrected, ...(corrected && { originalQuestion: original }) };
}

function repeatRequest(current: Exclude<Awaited<ReturnType<typeof currentSubmission>>, Response>, input: RetryRequest, encoded: string) {
  if (input.revision !== current.submission.revision) return conflict();

  const existing = getTextCheck(current.submission, input.requestId);
  if (!existing) return null;
  if (existing.request !== encoded) return conflict();

  if (existing.outcome) {
    const { completed, parts } = JSON.parse(existing.outcome) as { completed: boolean; parts?: CheckedPart[] };
    return Response.json({ completed, parts });
  }

  if (existing.completion_version !== current.homework.completion_version) return conflict();
  if (existing.checklist_version !== getChecklist(current.submission)?.checklist.version) return conflict();
  return existing.deadline > Date.now() ? Response.json({ completed: false, pending: true }) : conflict();
}

async function runTextCheck(state: ChecklistMutation, input: RetryRequest, encoded: string) {
  const answers = typedAnswers(state, input.exercises);
  if (answers instanceof Response) return answers;
  if (!answers) return error("Įrašyk visą sąlygą ir atsakymą prie kiekvienos pasirinktos dalies.");

  const deadline = Date.now() + RETRY_BUDGET_MS;
  const claimed = claimTextCheck(state, input.requestId, encoded, answers, deadline);
  if (!claimed) return repeatRequest(state, input, encoded) ?? conflict();

  let grading: Awaited<ReturnType<typeof evaluateTypedExercises>> | null = null;
  try {
    const data = answers.map(({ id, question, answer, originalQuestion, blankAnswers }) => ({
      id, question, answer, originalQuestion, blankAnswers,
    }));
    grading = await evaluateTypedExercises(data, input.requestId, deadline - Date.now());
  } catch {
    // The attempt already contains the submitted text and can be retried.
  }

  const result = finishTextCheck(claimed, input.requestId, answers.map(answer => answer.id), grading);
  return result ? Response.json(result) : conflict();
}

export async function POST(request: Request, ctx: Context) {
  const current = await currentSubmission(ctx);
  if (current instanceof Response) return current;

  const input = retryRequest.safeParse(await request.json().catch(() => null));
  if (!input.success) return error("Patikrink pasirinktų dalių klausimus ir atsakymus.");

  const encoded = JSON.stringify(input.data);
  const existing = repeatRequest(current, input.data, encoded);
  if (existing) return existing;
  if (!isAiConfigured()) return error("AI tikrinimas dabar nepasiekiamas. Bandyk vėliau.", 503);

  const state = getState(current, input.data);
  return state instanceof Response ? state : runTextCheck(state, input.data, encoded);
}
