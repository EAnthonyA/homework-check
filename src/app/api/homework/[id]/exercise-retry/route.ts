import { randomUUID } from "node:crypto";
import { getSession } from "@/lib/auth";
import { evaluateExercise } from "@/lib/ai";
import { exerciseKey, nextExercise, RETRY_BUDGET_MS, type ExerciseResult } from "@/lib/exercise-progress";
import { claimExerciseRetry, finishExerciseRetry, getHomeworkById, getSubmission, listExerciseRetries, type HomeworkRow, type RetryIdentity } from "@/lib/repo";
import { sanitizeFreeText } from "@/lib/sanitize";
import { submissionView } from "@/lib/submission-view";
import { validatePhotos } from "@/lib/upload-rules";
import { discardUnsavedUploads, loadUpload, saveUpload } from "@/lib/uploads";

function error(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

async function parseRequest(request: Request) {
  const form = await request.formData();
  const file = form.get("photo");
  if (file !== null) {
    if (!(file instanceof File) || form.getAll("photo").length !== 1) throw new Error("Pasirink vieną nuotrauką.");
    validatePhotos([file]);
  }
  const text = form.get("answer") ?? "";
  if (typeof text !== "string" || text.length > 500) throw new Error("Įrašyk trumpą atsakymą.");
  const answer = sanitizeFreeText(text, 500);
  const attempt = Number(form.get("attempt"));
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("Netinkamas bandymas.");
  return { file, answer, key: String(form.get("key")), revision: Number(form.get("revision")), attempt };
}

type RetryInput = Awaited<ReturnType<typeof parseRequest>>;

function validateAction(exercise: ExerciseResult, input: RetryInput) {
  if (exercise.action === "recheck") return !input.answer && !input.file;
  if (exercise.action === "photo") return Boolean(input.file && !input.answer);
  return Boolean(input.answer) !== Boolean(input.file);
}

async function grade(homework: HomeworkRow, view: ReturnType<typeof submissionView>, part: ExerciseResult,
  input: RetryInput, photo: string | null, deadline: number, submissionId: string) {
  const priorPhotos = listExerciseRetries(submissionId, input.revision)
    .filter(attempt => exerciseKey(attempt.exercise_key) === input.key && attempt.attempt < input.attempt
      && attempt.photo)
    .map(attempt => attempt.photo!)
    .slice(-7);
  const paths = [...view.imagePaths, ...priorPhotos];
  if (photo) paths.push(photo);
  const images = await Promise.all(paths.map(loadUpload));
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Retry expired");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      evaluateExercise({ subject: homework.subject, description: homework.description, details: homework.details,
        images, exercise: { verifiedQuestion: part.question, part: part.part, answer: input.answer, hasPhoto: Boolean(photo), priorPhotoCount: priorPhotos.length, action: part.action! },
      }, part.question, randomUUID(), remaining),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Retry expired")), remaining); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function existingAttempt(id: RetryIdentity) {
  const found = listExerciseRetries(id.submissionId, id.revision)
    .some(row => row.exercise_key === id.key && row.attempt === id.attempt);
  return found ? Response.json({ ok: true }) : error("Darbo būsena pasikeitė.", 409);
}

async function runRetry(homework: HomeworkRow, view: ReturnType<typeof submissionView>, submissionId: string,
  exercise: ExerciseResult, input: RetryInput) {
  const deadline = Date.now() + RETRY_BUDGET_MS;
  const id = { submissionId, revision: input.revision, key: input.key, attempt: input.attempt };
  if (!claimExerciseRetry(id, deadline, input.answer, homework.completion_version)) {
    return existingAttempt(id);
  }

  let photo: string | null = null;
  let committed = false;
  try {
    let grading = null;
    try {
      if (input.file) photo = (await saveUpload(input.file)).imagePath;
      grading = await grade(homework, view, exercise, input, photo, deadline, submissionId);
    } catch {
      // A missing retained image or expired request still leaves the worksheet available.
    }
    const complete = view.knownScope && !view.aiUsedManualTask
      && view.exercises.every(item => item.key === id.key || item.status === "correct");
    committed = finishExerciseRetry(id, homework.completion_version, {
      status: grading?.status ?? "inconclusive",
      hint: grading?.hint ?? "", evidence: grading ? JSON.stringify(grading.evidence) : null, photo,
    }, complete);
    if (!committed) return error("Darbas pasikeitė. Peržiūrėk naujausią pateikimą.", 409);
    return Response.json({ ok: true, completed: Boolean(getHomeworkById(homework.id)?.done_at) });
  } finally {
    if (photo && !committed) discardUnsavedUploads([photo]);
  }
}

export async function POST(request: Request, ctx: RouteContext<"/api/homework/[id]/exercise-retry">) {
  const session = await getSession();
  if (!session) return error("unauthorized", 401);
  if (session.role !== "kid") return error("forbidden", 403);
  let input: RetryInput;
  try {
    input = await parseRequest(request);
  } catch (cause) {
    return error(cause instanceof Error ? cause.message : "Netinkamas bandymas.");
  }

  const { id } = await ctx.params;
  const homework = getHomeworkById(id);
  const submission = getSubmission(session.id, id);
  if (!homework || !submission) return error("Pateikimas nerastas.", 404);

  return retryCurrentSubmission(homework, submission, input);
}

function retryCurrentSubmission(homework: HomeworkRow, submission: NonNullable<ReturnType<typeof getSubmission>>, input: RetryInput) {
  if (submission.revision !== input.revision) return error("Pateikimas pasikeitė.", 409);
  const view = submissionView(submission);
  const exercise = view.exercises.find(item => item.key === input.key);
  if (!exercise) return error("Užduoties dalis nerasta.", 404);
  if (input.attempt <= exercise.attempt) return Response.json({ ok: true, completed: Boolean(homework.done_at) });
  const available = !homework.done_at && exercise.action && input.attempt === exercise.attempt + 1;
  if (!available || nextExercise(view.exercises)?.key !== input.key) return error("Darbo būsena pasikeitė.", 409);
  if (!validateAction(exercise, input)) return error("Patikrink pasirinktos dalies atsakymą.");
  return runRetry(homework, view, submission.id, exercise, input);
}
