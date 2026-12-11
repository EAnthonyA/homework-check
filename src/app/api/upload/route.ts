import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getSession } from "@/lib/auth";
import { getHomeworkById, getSubmission, commitSubmission, getChecklist } from "@/lib/repo";
import { saveUpload, discardUnsavedUploads, loadUpload } from "@/lib/uploads";
import { MAX_PHOTOS, validatePhotos } from "@/lib/upload-rules";
import { evaluateHomeworkChecklist, isAiConfigured, type HomeworkEvaluation } from "@/lib/ai";
import { buildPhotoChecklist, type HomeworkChecklist } from "@/lib/homework-checklist";

function previousImagePaths(submission: ReturnType<typeof getSubmission>): string[] {
  const paths: unknown = submission?.image_paths ? JSON.parse(submission.image_paths) : submission ? [submission.image_path] : [];
  if (!Array.isArray(paths) || !paths.every((value): value is string => typeof value === "string")) throw new Error();
  return paths;
}

function validRetained(retained: FormDataEntryValue[], previous: string[], fileCount: number): retained is string[] {
  return retained.every((value): value is string => typeof value === "string" && previous.includes(value))
    && new Set(retained).size === retained.length
    && retained.length + fileCount <= MAX_PHOTOS
    && retained.length + fileCount > 0;
}

async function readSelection(request: Request, userId: string) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "invalid form data" }, { status: 400 });
  }

  const homeworkId = String(form.get("homeworkId") ?? "");
  const files = form.getAll("file");
  const retained = form.getAll("retained");
  if (!homeworkId || !files.every((file): file is File => file instanceof File)) {
    return NextResponse.json({ error: "homeworkId and file are required" }, { status: 400 });
  }

  const homework = getHomeworkById(homeworkId);
  if (!homework) {
    return NextResponse.json({ error: "homework not found" }, { status: 404 });
  }
  if (homework.done_at) {
    return NextResponse.json({ error: "Darbas jau pažymėtas kaip atliktas. Pirmiausia tėvai turi jį grąžinti taisyti." }, { status: 409 });
  }
  const submission = getSubmission(userId, homeworkId);
  let previousPaths: string[] = [];
  try {
    previousPaths = previousImagePaths(submission);
  } catch {
    return NextResponse.json({ error: "Ankstesnių nuotraukų perskaityti nepavyko." }, { status: 409 });
  }
  if (!validRetained(retained, previousPaths, files.length)) {
    return NextResponse.json({ error: "Pasirink tinkamas nuotraukas." }, { status: 400 });
  }
  try {
    if (files.length) validatePhotos(files);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Netinkamos nuotraukos." }, { status: 400 });
  }
  const expectedChecklistVersion = submission ? getChecklist(submission)?.checklist.version ?? null : null;
  return { homeworkId, homework, submission, expectedChecklistVersion, retained, files };
}

async function evaluateSelection(
  homework: NonNullable<ReturnType<typeof getHomeworkById>>,
  images: Array<{ imageBytes: Uint8Array; mimeType: string }>,
  requestId: string,
): Promise<{ ai: HomeworkEvaluation | null; aiError: string | null; checklist: HomeworkChecklist | null }> {
  if (!isAiConfigured()) return { ai: null, aiError: null, checklist: null };
  const aiError = "Nepavyko patikrinti visų dalių iš nuotraukų. Gali įrašyti atsakymus prie užduoties.";

  try {
    const result = await evaluateHomeworkChecklist({
      images, subject: homework.subject, description: homework.description, details: homework.details,
    }, requestId);
    return { ai: result.evaluation, aiError: result.failed ? aiError : null, checklist: result.checklist };
  } catch (error) {
    console.error("[ai] homework evaluation failed:", error);
    return { ai: null, aiError, checklist: buildPhotoChecklist([homework.description, homework.details].join("\n"), null, null) };
  }
}

function submissionResponse(imagePaths: string[], submission: NonNullable<ReturnType<typeof getSubmission>>, completed: boolean) {
  return NextResponse.json({
    ok: true,
    imagePath: imagePaths[0],
    imagePaths,
    completed,
    ai: submission.ai_done === null ? null : {
      done: completed,
      correct: submission.ai_correct === null ? null : submission.ai_correct === 1,
      canVerifyCorrectness: submission.ai_can_verify_correctness === 1,
      needsClearerPhoto: submission.ai_needs_clearer_photo === 1,
      summary: submission.ai_summary,
      goodParts: JSON.parse(submission.ai_good_parts ?? "[]") as string[],
      needsWork: JSON.parse(submission.ai_needs_work ?? "[]") as string[],
    },
    aiError: submission.ai_error,
  });
}

function saveEvaluation(
  selection: Exclude<Awaited<ReturnType<typeof readSelection>>, NextResponse>,
  userId: string,
  imagePaths: string[],
  ai: HomeworkEvaluation | null,
  aiError: string | null,
  checklist: HomeworkChecklist | null,
): boolean {
  const evaluation = ai ? {
    aiDone: ai.done,
    aiCorrect: ai.correct,
    aiCanVerifyCorrectness: ai.canVerifyCorrectness,
    aiNeedsClearerPhoto: ai.needsClearerPhoto,
    aiSummary: ai.summary,
    aiGoodParts: ai.goodParts,
    aiNeedsWork: ai.needsWork,
    aiDebug: JSON.stringify(ai.debug),
  } : {};
  return commitSubmission({
    userId,
    homeworkId: selection.homeworkId,
    imagePaths,
    expectedRevision: selection.submission?.revision ?? null,
    ...evaluation,
    aiError,
    aiEvaluatedAt: ai || aiError ? new Date().toISOString() : null,
  }, selection.homework.completion_version, {
    checklist, homework: selection.homework, expectedChecklistVersion: selection.expectedChecklistVersion,
  });
}

export async function POST(request: Request) {
  const requestId = randomUUID();
  const started = Date.now();
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  console.info("[upload] received", JSON.stringify({ requestId }));
  const selection = await readSelection(request, session.id);
  if (selection instanceof NextResponse) {
    console.info("[upload] rejected", JSON.stringify({ requestId, status: selection.status, elapsedMs: Date.now() - started }));
    return selection;
  }
  const { homework, retained, files } = selection;
  console.info("[upload] accepted", JSON.stringify({ requestId, fileCount: files.length, retainedCount: retained.length, totalBytes: files.reduce((total, file) => total + file.size, 0) }));

  const savedPaths: string[] = [];
  const imagePaths: string[] = [...retained];
  let committed = false;
  try {
    for (const file of files) {
      const { imagePath } = await saveUpload(file);
      imagePaths.push(imagePath);
      savedPaths.push(imagePath);
    }

    const retainedImages = [];
    for (const [index, imagePath] of retained.entries()) {
      try {
        retainedImages.push(await loadUpload(imagePath));
      } catch {
        return NextResponse.json({ error: `Išsaugota ${index + 1} nuotrauka nepasiekiama. Pašalink ją ir pridėk iš naujo.` }, { status: 409 });
      }
    }

    // Evaluate every page together as one submission.
    const newImages = await Promise.all(files.map(async (file) => ({
      imageBytes: new Uint8Array(await file.arrayBuffer()),
      mimeType: file.type,
    })));
    const { ai, aiError, checklist } = await evaluateSelection(homework, [...retainedImages, ...newImages], requestId);

    committed = saveEvaluation(selection, session.id, imagePaths, ai, aiError, checklist);
    if (!committed) {
      return NextResponse.json({ error: "Darbo būsena pasikeitė vertinant. Atnaujink puslapį prieš pateikdamas dar kartą." }, { status: 409 });
    }

    // AI approval requires a complete *and* correct solution. Incorrect or
    // unverifiable work stays active with its photos and feedback for a retry.
    const submission = getSubmission(session.id, homework.id)!;
    return submissionResponse(imagePaths, submission, Boolean(getHomeworkById(homework.id)?.done_at));
  } catch (err) {
    console.error("[upload] failed:", err);
    return NextResponse.json(
      { error: "Nepavyko išsaugoti nuotraukų. Bandyk dar kartą." },
      { status: 500 },
    );
  } finally {
    if (!committed) discardUnsavedUploads(savedPaths);
    console.info("[upload] finished", JSON.stringify({ requestId, committed, elapsedMs: Date.now() - started }));
  }
}
