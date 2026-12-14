import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { SCHEMA_SQL } from "../src/lib/schema";
import {
  assessmentDataRowCount,
  assessmentPagePathFromHomework,
  canReconcileAssessmentSchedule,
  parseAssessments,
} from "../src/lib/scraper/assessments";
import { parseMessageDetail, parseMessageList, shouldImportMessage } from "../src/lib/scraper/messages";
import { parseRemarks } from "../src/lib/scraper/remarks";
import { assessmentsPagePath } from "../src/lib/scraper/source";
import { weekStart } from "../src/lib/timezone";

const directory = mkdtempSync(path.join(tmpdir(), "homework-unit-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.UPLOAD_DIR = path.join(directory, "uploads");

// Start with the deployed single-image schema to exercise real startup migration.
const legacy = new DatabaseSync(process.env.DB_PATH);
legacy.exec(SCHEMA_SQL.replace("  image_paths TEXT,\n", "").replace("  revision INTEGER NOT NULL DEFAULT 1,\n", "").replace("  ai_can_verify_correctness INTEGER,\n", "").replace("  ai_needs_clearer_photo INTEGER,\n", "").replace("  manual_task_text TEXT,\n", "").replace("  ai_used_manual_task INTEGER,\n", "").replace("  done_source TEXT,\n", "").replace("  completion_version INTEGER NOT NULL DEFAULT 0,\n", ""));
legacy.exec(`
  INSERT INTO users (id, google_sub, email, name, role) VALUES ('kid', 'kid', 'kid@example.test', 'Vaikas', 'kid');
  INSERT INTO users (id, google_sub, email, name, role) VALUES ('parent', 'parent', 'parent@example.test', 'Tėvai', 'parent');
  INSERT INTO homework_items (id, source_id, subject, description, due_date, done_at, done_by)
    VALUES ('legacy', 'legacy', 'Matematika', 'Pratimai', '2020-01-01', '2020-01-01T12:00:00Z', 'parent');
  INSERT INTO submissions (id, user_id, homework_id, image_path) VALUES ('old', 'kid', 'legacy', '/api/uploads/old.jpg');
`);
legacy.close();

const repo = await import("../src/lib/repo");
const { getDb } = await import("../src/lib/db");
const { submissionView } = await import("../src/lib/submission-view");
const { validatePhotos, MAX_PHOTOS, MAX_PHOTO_BYTES } = await import("../src/lib/upload-rules");
const { saveUpload, discardUnsavedUploads, purgeExpiredUploads, uploadDir } = await import("../src/lib/uploads");
const {
  createLearningGuidance, createStartingHelp, createSubjectTutor,
  evaluateHomeworkImages, evaluateHomeworkSubmission, verifyIncorrectHomeworkImages,
} = await import("../src/lib/ai");
const { parseHelpHistory } = await import("../src/lib/starting-help-history");

after(() => {
  getDb().close();
  rmSync(directory, { recursive: true, force: true });
});

function homework(sourceId: string, dueDate = "2020-01-01") {
  return repo.upsertHomeworkItem({ sourceId, subject: "Matematika", description: "Puslapiai 1–3", dueDate }).item;
}

test("legacy photo migrates once, keeping unknown completion source neutral", () => {
  const submission = repo.getSubmission("kid", "legacy")!;
  assert.deepEqual(submissionView(submission).imagePaths, ["/api/uploads/old.jpg"]);
  assert.equal(submission.ai_can_verify_correctness, null);
  assert.equal(submission.manual_task_text, null);
  assert.equal(submission.revision, 1);
  assert.equal(repo.getHomeworkById("legacy")!.done_source, null);
  execFileSync(process.execPath, ["--import", "tsx", "-e", "require('./src/lib/db.ts').getDb().close()"], { env: process.env });
  assert.equal(repo.getSubmission("kid", "legacy")!.image_paths, '["/api/uploads/old.jpg"]');
});

test("assessment parser preserves the source's date, type, group, topic and entered date", () => {
  const html = `
    <table><tr><th>Eil. Nr.</th><th>Data</th><th>Atsiskaitomojo darbo tipas</th><th>Grupė</th><th>Atsiskaitomojo darbo tema</th><th>Įvesta</th></tr>
    <tr><td>1</td><td>2026-10-01</td><td>Kontrolinis darbas</td><td>Matematika (-) 5b</td><td>Natūralieji skaičiai</td><td>2026-09-11</td></tr>
    </table>`;
  const items = parseAssessments(html);
  assert.equal(assessmentDataRowCount(html), 1);
  assert.deepEqual(items, [{
    assessmentDate: "2026-10-01",
    assessmentType: "Kontrolinis darbas",
    groupName: "Matematika (-) 5b",
    topic: "Natūralieji skaičiai",
    enteredDate: "2026-09-11",
  }]);
});

test("assessment parser identifies nonempty rows that it cannot safely reconcile", () => {
  const html = `
    <table><tr><th>Eil. Nr.</th><th>Data</th><th>Atsiskaitomojo darbo tipas</th><th>Grupė</th><th>Atsiskaitomojo darbo tema</th><th>Įvesta</th></tr>
    <tr><td>1</td><td>nenurodyta</td><td>Kontrolinis darbas</td><td>Matematika (-) 5b</td><td>Natūralieji skaičiai</td><td>2026-09-11</td></tr>
    </table>`;
  assert.equal(assessmentDataRowCount(html), 1);
  assert.deepEqual(parseAssessments(html), []);
});

test("assessment route is read from the source homework navigation", () => {
  assert.equal(
    assessmentPagePathFromHomework('<a href="/7/lt/page/control_work/dates_pupil">Atsiskaitymai</a>'),
    "/7/lt/page/control_work/dates_pupil",
  );
  assert.equal(assessmentPagePathFromHomework("<a href='/unrelated'>Kita</a>"), null);
});

test("assessment page has a stable default, while allowing an environment override", () => {
  const previous = process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE;
  delete process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE;
  assert.equal(assessmentsPagePath(), "/1/lt/page/control_work/dates_pupil");
  process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE = "/l/lt/page/control_work/dates_pupil";
  assert.equal(assessmentsPagePath(), "/1/lt/page/control_work/dates_pupil");
  process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE = "/custom-assessments";
  assert.equal(assessmentsPagePath(), "/custom-assessments");
  if (previous === undefined) delete process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE;
  else process.env.HOMEWORK_SOURCE_ASSESSMENTS_PAGE = previous;
});

test("an unavailable or empty assessment schedule cannot retire existing upcoming assessments", () => {
  assert.equal(canReconcileAssessmentSchedule(0, 0, true), false);
  assert.equal(canReconcileAssessmentSchedule(0, 1, true), false);
  assert.equal(canReconcileAssessmentSchedule(1, 1, true), true);
  assert.equal(canReconcileAssessmentSchedule(0, 0, false), true);
});

test("remarks parser reads the source rating icons and rejects incomplete tables", () => {
  const headers = "<tr><th>Tipas</th><th>Data</th><th>Pamoka</th><th>Mokytojas</th><th>Turinys</th></tr>";
  const row = (rating: number) => `<tr>
    <td><img src="/layout/images/rating-${rating}.svg"></td>
    <td>2026-12-09 12:56:10</td><td><a>Dailė</a></td><td>Mokytoja</td>
    <td>Pastabos &amp; pagyrimai</td>
  </tr>`;
  const html = `<table>${headers}${[0, 1, 2, 9].map(row).join("")}</table>`;
  const items = parseRemarks(html);
  assert.deepEqual(items.map((item) => item.kind), ["concern", "praise", "info", "unknown"]);
  assert.equal(items[0].body, "Pastabos & pagyrimai");
  assert.equal(items[0].occurredAt, "2026-12-09 12:56:10");
  assert.equal(items[0].id, parseRemarks(html)[0].id);
  assert.deepEqual(parseRemarks(`<table>${headers}<tr><td colspan="5">Tuščia</td></tr></table>`), []);
  assert.throws(() => parseRemarks("<html></html>"), /table was not found/);
  assert.throws(() => parseRemarks(`<table>${headers}<tr><td>broken</td></tr></table>`), /row layout/);
});

test("the first remarks import is quiet and later imports are deduplicated and reset at midnight", () => {
  const date = "2026-12-09";
  const sample = { subject: "Dailė", teacher: "Mokytoja", body: "Trumpas įrašas." };
  const initial = { ...sample, id: "initial", kind: "concern", occurredAt: `${date} 08:15:00` } as const;
  assert.equal(repo.importRemarks([initial], date), 1);
  assert.equal(repo.listRemarks("kid", date, "kid").announcement, null);
  assert.equal(repo.listRemarks("kid", date, "kid").unreadCount, 1);

  const later = { ...sample, id: "later", kind: "praise", occurredAt: `${date} 11:15:00` } as const;
  assert.equal(repo.importRemarks([initial, later], date), 1);
  assert.equal(repo.importRemarks([initial, later], date), 0);
  const unknown = { ...sample, id: "unknown", kind: "unknown", occurredAt: `${date} 13:15:00` } as const;
  assert.equal(repo.importRemarks([unknown], date), 1);
  assert.equal(repo.listRemarks("kid", date, "kid").announcement?.id, "later");
  assert.equal(repo.listRemarks("kid", date, "kid").mood, "praise");
  assert.equal(repo.claimRemarkAnnouncement("kid", "later", date), true);
  assert.equal(repo.listRemarks("kid", date, "kid").mood, "praise");
  assert.equal(repo.listRemarks("kid", "2026-12-10", "kid").mood, null);
  assert.equal(repo.listRemarks("kid", "2026-12-10", "kid").unreadCount, 3);
});

test("the school week starts on Monday, including across a year boundary", () => {
  assert.equal(weekStart("2027-01-03"), "2026-12-28");
  assert.equal(weekStart("2027-01-04"), "2027-01-04");
});

test("message parser reads full content, attachment paths, unread state, and pagination", () => {
  const list = parseMessageList(`
    <table class="messageListTable">
      <tr data-url="/1/lt/page/message_new/message/42" class="unreadMessageEnvelope"><td /></tr>
      <tr data-url="/1/lt/page/message_new/message/43" class="readMessageEnvelope"><td /></tr>
    </table>
    <a class="pag-next" href="/1/lt/page/message_new/message_list/date_desc/2">Kitas</a>
  `);
  assert.deepEqual(list, {
    items: [{ sourceId: "42", unread: true }, { sourceId: "43", unread: false }],
    nextPagePath: "/1/lt/page/message_new/message_list/date_desc/2",
  });

  const detail = parseMessageDetail(`
    <h3 class="subTitle">Svarbus pranešimas</h3>
    <div id="messageContainer-42">
      <span class="messageInboxSenderLabel">Mokytoja <div>Administracija</div></span>
      <span class="messageInboxDateLabel">2026-09-28 16:30:00</span>
      <div class="messageText"><p>Visa žinutė.</p><p>Antra eilutė.</p></div>
      <div class="messageFilesContainer"><a href="/1/lt/action/lostandfound/download_file/12/token" title="tvarkaraštis.pdf">Failas</a></div>
    </div>
  `, "42");
  assert.deepEqual(detail, {
    sender: "Mokytoja Administracija",
    subject: "Svarbus pranešimas",
    body: "Visa žinutė. Antra eilutė.",
    receivedAt: "2026-09-28 16:30:00",
    attachments: [{ name: "tvarkaraštis.pdf", sourcePath: "/1/lt/action/lostandfound/download_file/12/token" }],
  });
  assert.equal(shouldImportMessage({ sourceId: "42", unread: true }, false), true);
  assert.equal(shouldImportMessage({ sourceId: "43", unread: false }, false), false);
  assert.equal(shouldImportMessage({ sourceId: "43", unread: false }, true), true);
});

test("messages and their attachment metadata are retained locally", () => {
  const created = repo.upsertMessageItem({
    sourceId: "source-message", sender: "Mokytoja", subject: "Tema", body: "Žinutė", receivedAt: "2026-09-28 16:30:00",
    attachments: [{ name: "failas.pdf", sourcePath: "/1/lt/action/lostandfound/download_file/1/token" }],
  });
  assert.equal(created.created, true);
  const saved = repo.listMessages().find((item) => item.id === created.item.id)!;
  assert.equal(saved.body, "Žinutė");
  assert.equal(repo.listMessageAttachments(saved.id)[0]?.name, "failas.pdf");
  assert.ok(repo.listUnreadMessages("kid").some((item) => item.id === saved.id));
  repo.markMessageRead("kid", saved.id);
  assert.ok(!repo.listUnreadMessages("kid").some((item) => item.id === saved.id));
  assert.ok(repo.listUnreadMessages("parent").some((item) => item.id === saved.id));
});

test("assessment reconciliation retires removed rows and retains upcoming rows", () => {
  const active = repo.upsertAssessmentItem({
    sourceId: "assessment-active",
    assessmentDate: "2099-01-02",
    assessmentType: "Kontrolinis darbas",
    groupName: "Matematika 5b",
    topic: "Skaičiai",
  }).item;
  repo.upsertAssessmentItem({
    sourceId: "assessment-retired",
    assessmentDate: "2099-01-03",
    assessmentType: "Testas",
    groupName: "Lietuvių kalba 5b",
    topic: "Skaitymas",
  });
  repo.deactivateAssessments();
  repo.upsertAssessmentItem({
    sourceId: active.source_id,
    assessmentDate: active.assessment_date,
    assessmentType: active.assessment_type,
    groupName: active.group_name,
    topic: active.topic,
  });
  assert.deepEqual(repo.listUpcomingAssessments("2099-01-01").map((item) => item.source_id), ["assessment-active"]);
});

test("an incorrect AI verdict keeps the latest photo set active for correction", () => {
  const item = homework("replace");
  const first = { userId: "kid", homeworkId: item.id, imagePaths: ["/a.jpg"], aiDone: false };
  assert.equal(repo.commitSubmission(first, 0), true);
  const aiDebug = JSON.stringify({
    model: "gemini-2.5-flash",
    taskTextVisibility: "clear",
    handwritingLegibility: "mixed",
    checks: [{ part: "U209 b)", verdict: "incorrect", questionRead: "(324 − 36) : a", answerRead: "6", reason: "AI užfiksavo neatitikimą; peržiūrėk nuotrauką." }],
    notes: ["Vienas skaičius gali būti neaiškiai įskaitomas."],
    rawResponse: "{...}",
  });
  assert.equal(repo.commitSubmission({ ...first, imagePaths: ["/b.jpg", "/c.jpg", "/d.jpg"], aiDone: true, aiCorrect: false, aiSummary: "Yra klaidų", aiDebug }, 0), true);
  const saved = submissionView(repo.getSubmission("kid", item.id)!);
  assert.deepEqual(saved.imagePaths, ["/b.jpg", "/c.jpg", "/d.jpg"]);
  assert.equal(saved.imagePath, "/b.jpg");
  assert.equal(saved.aiCorrect, false);
  assert.equal(saved.aiCanVerifyCorrectness, null);
  assert.equal(saved.aiDebug, null);
  const parentView = submissionView(repo.getSubmission("kid", item.id)!, true);
  assert.equal(parentView.aiDebug?.handwritingLegibility, "mixed");
  assert.equal(parentView.aiDebug?.checks[0]?.answerRead, "6");
  assert.equal(repo.listSubmissionsForHomework(item.id).length, 1);
  assert.equal(repo.getHomeworkById(item.id)!.done_source, null);
  assert.equal(repo.getHomeworkById(item.id)!.done_at, null);
  assert.ok(!repo.listHomeworkHistory().some((entry) => entry.id === item.id));
});

test("only a complete and correct AI verdict completes homework", () => {
  const item = homework("correct");
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/correct.jpg"], aiDone: true, aiCorrect: true,
  }, 0), true);
  assert.equal(repo.getHomeworkById(item.id)!.done_source, "ai");
  assert.ok(repo.listHomeworkHistory().some((entry) => entry.id === item.id));
});

test("a manually supplied task condition never auto-completes homework", () => {
  const item = homework("manual-task");
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/manual.jpg"], aiDone: true, aiCorrect: true,
    manualTaskText: "(324 − 36) : a = 324 : a − 36 : 6", aiUsedManualTask: true,
  }, 0), true);
  const submission = repo.getSubmission("kid", item.id)!;
  assert.equal(submission.manual_task_text, "(324 − 36) : a = 324 : a − 36 : 6");
  assert.equal(submission.ai_used_manual_task, 1);
  assert.equal(repo.getHomeworkById(item.id)!.done_at, null);
});

test("a manually supplied condition completes only after photo evidence is independently verified", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const inputs: Array<{ contents: Array<{ parts: Array<{ text?: string }> }> }> = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    inputs.push(JSON.parse(String(init.body)));
    return geminiResponse(assessment(true));
  });
  const result = await evaluateHomeworkSubmission({ ...gradingInput, manualTaskText: "Visas klausimas" });
  assert.equal(result.debug.manualTaskVerified, true);
  assert.match(inputs[0].contents[0].parts.at(-1)?.text ?? "", /Visas klausimas/);
  assert.doesNotMatch(inputs[1].contents[0].parts.at(-1)?.text ?? "", /Visas klausimas/);
  const item = homework("manual-verified");
  repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/manual.jpg"], aiDone: true, aiCorrect: true,
    aiUsedManualTask: true, manualTaskVerified: result.debug.manualTaskVerified, aiDebug: JSON.stringify(result.debug),
  }, 0);
  assert.equal(repo.getHomeworkById(item.id)?.done_source, "ai");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AiVerdict } = await import("../src/components/ai-verdict");
  const submission = submissionView(repo.getSubmission("kid", item.id)!);
  assert.equal(submission.aiManualTaskVerified, true);
  assert.match(renderToStaticMarkup(createElement(AiVerdict, { submission })), /Atlikta ir teisinga/);
  const legacy = submissionView(repo.getSubmission("kid", homework("manual-task").id)!);
  assert.equal(legacy.aiManualTaskVerified, false);
  assert.match(renderToStaticMarkup(createElement(AiVerdict, { submission: legacy })), /Reikia tėvų peržiūros/);
});

test("a stale manual correction cannot overwrite replacement photos", () => {
  const item = homework("manual-race");
  const oldPhotos = ["/old.jpg"];
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: oldPhotos, aiDone: true, aiCorrect: false }, 0), true);
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/new.jpg"], aiDone: true, aiCorrect: false }, 0), true);
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: oldPhotos, aiDone: true, aiCorrect: true,
    manualTaskText: "Patikslinta sąlyga", aiUsedManualTask: true, expectedSubmissionImagePaths: oldPhotos,
  }, 0), false);
  assert.deepEqual(submissionView(repo.getSubmission("kid", item.id)!).imagePaths, ["/new.jpg"]);
});

test("submission revisions reject stale retries and retain event history", () => {
  const item = homework("revision-history");
  const base = { userId: "kid", homeworkId: item.id, imagePaths: ["/page.jpg"] };
  assert.equal(repo.commitSubmission({ ...base, expectedRevision: null, aiDone: false }, 0), true);
  assert.equal(repo.commitSubmission({ ...base, expectedRevision: null, aiDone: true, aiCorrect: true }, 0), false);
  assert.equal(repo.commitSubmission({ ...base, expectedRevision: 1, aiDone: true, aiCorrect: true }, 0), true);
  assert.equal(repo.getSubmission("kid", item.id)?.revision, 2);
  const events = getDb().prepare("SELECT event_type, reason, submission_revision FROM homework_events WHERE homework_id = ? ORDER BY rowid").all(item.id);
  assert.deepEqual(events.map((event) => [event.event_type, event.reason, event.submission_revision]), [
    ["check", "incomplete", 1], ["check", "correct", 2], ["worksheet_resubmitted", null, 2], ["ai_completed", null, null],
  ]);
  const report = repo.homeworkQualityReport("2000-01-01");
  assert.ok(report.summary);
});

test("quality report counts child checks and recovery for the same child", () => {
  const item = homework("quality-child");
  const insert = getDb().prepare(`
    INSERT INTO homework_events (id, homework_id, user_id, event_type, reason, action, created_at)
    VALUES (?, ?, ?, ?, ?, ?, '2100-01-01T00:00:00.000Z')
  `);
  insert.run("quality-kid-check", item.id, "kid", "check", "incorrect", "fix_and_retry");
  insert.run("quality-parent-check", item.id, "parent", "check", "correct", "complete");
  insert.run("quality-parent-ai", item.id, "parent", "ai_completed", null, null);
  let report = repo.homeworkQualityReport("2099-01-01");
  assert.ok(report.summary);
  assert.equal(report.summary.assignments, 1);
  assert.equal(report.summary.first_check_correct, 0);
  assert.equal(report.summary.recovered_by_ai, 0);
  assert.deepEqual(report.reasons.map((row) => [row.reason, row.count]), [["incorrect", 1]]);
  insert.run("quality-kid-ai", item.id, "kid", "ai_completed", null, null);
  report = repo.homeworkQualityReport("2099-01-01");
  assert.ok(report.summary);
  assert.equal(report.summary.recovered_by_ai, 1);
});

test("quality report uses the first recorded check when retries cross the cutoff", () => {
  const item = homework("quality-cutoff");
  const insert = getDb().prepare(`
    INSERT INTO homework_events (id, homework_id, user_id, event_type, reason, created_at)
    VALUES (?, ?, 'kid', ?, ?, ?)
  `);
  insert.run("cutoff-first", item.id, "check", "incorrect", "2199-12-01T00:00:00.000Z");
  insert.run("cutoff-retry", item.id, "check", "correct", "2200-01-02T00:00:00.000Z");
  insert.run("cutoff-complete", item.id, "ai_completed", null, "2200-01-02T00:00:01.000Z");
  const report = repo.homeworkQualityReport("2200-01-01T00:00:00.000Z");
  assert.ok(report.summary);
  assert.equal(report.summary.assignments, 1);
  assert.equal(report.summary.first_check_correct, 0);
  assert.equal(report.summary.recovered_by_ai, 1);
  assert.deepEqual(report.reasons.map((row) => [row.reason, row.count]), [["correct", 1]]);
});

test("quality page shows success rate and waits for five assignments before warning", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { SuccessRate } = await import("../src/components/quality-view");
  const report = {
    since: "2026-01-01",
    summary: { assignments: 4, first_check_correct: 1, recovered_by_ai: 1, parent_completed: 1, unresolved: 1 },
    reasons: [],
    reopenings: { count: 0 },
    repeatedEvidenceRequests: { count: 0 },
    focusedRetries: { attempts: 0, resolved: 0 },
    worksheetResubmissions: { count: 0 },
  };
  const small = renderToStaticMarkup(createElement(SuccessRate, { report }));
  assert.match(small, /50 %/);
  assert.match(small, /per mažai duomenų/);
  const low = renderToStaticMarkup(createElement(SuccessRate, { report: { ...report, summary: { ...report.summary, assignments: 5 } } }));
  assert.match(low, /40 %/);
  assert.match(low, /parodykite šią apžvalgą agentui/);
});

test("undo preserves evidence, restores overdue visibility, and is idempotent", () => {
  const item = homework("undo");
  repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/proof.jpg"], aiDone: true, aiCorrect: true }, 0);
  repo.markHomeworkDone(item.id, "parent");
  assert.equal(repo.getHomeworkById(item.id)!.done_source, "ai");
  repo.reopenHomework(item.id);
  repo.reopenHomework(item.id);
  const reopened = repo.getHomeworkById(item.id)!;
  assert.equal(reopened.completion_version, 2);
  assert.equal(reopened.done_at, null);
  assert.equal(reopened.done_by, null);
  assert.equal(reopened.done_source, null);
  assert.equal(repo.getSubmission("kid", item.id)!.ai_done, 1);
  assert.ok(repo.listUnfinishedHomework().some((entry) => entry.id === item.id));
  assert.ok(!repo.listHomeworkHistory().some((entry) => entry.id === item.id));
});

test("an in-flight AI result cannot overwrite parent completion or a complete/reopen cycle", () => {
  const item = homework("race");
  const input = { userId: "kid", homeworkId: item.id, imagePaths: ["/stale.jpg"], aiDone: true, aiCorrect: true };
  repo.markHomeworkDone(item.id, "parent");
  assert.equal(repo.commitSubmission(input, 0), false);
  assert.equal(repo.getHomeworkById(item.id)!.done_source, "parent");
  repo.reopenHomework(item.id);
  assert.equal(repo.commitSubmission(input, 0), false);
  assert.equal(repo.getSubmission("kid", item.id), undefined);
  assert.equal(repo.commitSubmission(input, 2), true);
});

test("missing or failed AI evaluation saves photos without completing homework", () => {
  for (const aiError of [null, "Evaluation failed"]) {
    const item = homework(`ai-${aiError}`);
    assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/1.jpg", "/2.jpg"], aiDone: null, aiError }, 0), true);
    assert.equal(repo.getHomeworkById(item.id)!.done_at, null);
    assert.equal(repo.getSubmission("kid", item.id)!.ai_error, aiError);
  }
});

test("photo rules accept 1–7 files and reject invalid sets before saving", async () => {
  const file = new File(["photo"], "photo.jpg", { type: "image/jpeg" });
  for (const count of Array.from({ length: MAX_PHOTOS }, (_, index) => index + 1)) assert.doesNotThrow(() => validatePhotos(Array(count).fill(file)));
  for (const files of [[], Array(MAX_PHOTOS + 1).fill(file), [new File([], "empty.jpg", { type: "image/jpeg" })],
    [file, new File(["no"], "bad.txt", { type: "text/plain" })],
    [new File([new Uint8Array(MAX_PHOTO_BYTES + 1)], "big.jpg", { type: "image/jpeg" })]]) {
    assert.throws(() => validatePhotos(files));
  }
  const saved = await saveUpload(file);
  assert.equal(readdirSync(process.env.UPLOAD_DIR!).length, 1);
  discardUnsavedUploads([saved.imagePath]);
  assert.equal(readdirSync(process.env.UPLOAD_DIR!).length, 0);
});

test("expired uploads are removed after three days while recent uploads remain", () => {
  const oldName = "00000000-0000-0000-0000-000000000001.jpg";
  const recentName = "00000000-0000-0000-0000-000000000002.jpg";
  writeFileSync(path.join(uploadDir(), oldName), "old");
  writeFileSync(path.join(uploadDir(), recentName), "recent");
  const now = Date.now();
  utimesSync(path.join(uploadDir(), oldName), new Date(now - 4 * 24 * 60 * 60 * 1_000), new Date(now - 4 * 24 * 60 * 60 * 1_000));
  assert.equal(purgeExpiredUploads(now), 1);
  assert.deepEqual(readdirSync(uploadDir()), [recentName]);
});

test("Gemini receives all pages in one request and returns one combined verdict", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    requests++;
    const body = JSON.parse(String(init.body));
    const images = body.contents[0].parts.filter((part: { inlineData?: unknown }) => part.inlineData);
    assert.equal(images.length, 3);
    assert.deepEqual(images.map((part: { inlineData: { data: string } }) => part.inlineData.data), ["AQ==", "Ag==", "Aw=="]);
    assert.match(String(init.body), /mediaResolution/);
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "LOW");
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"done":true,"canVerifyCorrectness":true,"correct":false,"summary":"Patikrink atsakymą."}' }] } }] });
  });
  const verdict = await evaluateHomeworkImages({ images: [1, 2, 3].map((n) => ({ imageBytes: new Uint8Array([n]), mimeType: "image/jpeg" })), subject: "Matematika", description: "Trys puslapiai", details: null });
  assert.equal(requests, 1);
  assert.equal(verdict.done, true);
  assert.equal(verdict.correct, false);
  assert.equal(verdict.canVerifyCorrectness, true);
  assert.equal(verdict.summary, "Patikrink atsakymą.");
  assert.deepEqual(verdict.goodParts, []);
  assert.deepEqual(verdict.needsWork, []);
  assert.equal(verdict.debug.model, "gemini-3.8-flash");
  assert.equal(verdict.debug.handwritingLegibility, "unknown");
});

test("starting help sends the selected part and photo without requiring a submission", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /\/models\/gemini-3\.8-flash:generateContent/);
    const body = JSON.parse(String(init.body));
    assert.match(String(init.body), /3 užduotis/);
    assert.match(String(init.body), /Never give the final answer/);
    assert.equal(body.contents[0].parts[0].inlineData.data, "AQ==");
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"guidance":"Pradėk nuo sąlygos.","parts":["3 užduotis"]}' }] } }] });
  });
  const result = await createStartingHelp({ subject: "Matematika", description: "3 ir 4 užduotys", details: null, mode: "start", part: "3 užduotis", question: "", history: [], image: { imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" } });
  assert.equal(result.guidance, "Pradėk nuo sąlygos.");
  assert.deepEqual(result.parts, ["3 užduotis"]);
});

test("starting help retains bounded, sanitized earlier questions for follow-ups", async (t) => {
  const turns = Array.from({ length: 10 }, (_, index) => ({
    question: `Klausimas ${index} <b>tekstas</b>`,
    guidance: `Užuomina ${index}`,
  }));
  const history = parseHelpHistory(JSON.stringify(turns));
  assert.equal(history.length, 8);
  assert.equal(history[0].question, "Klausimas 2 tekstas");
  assert.deepEqual(parseHelpHistory("invalid"), []);
  assert.deepEqual(parseHelpHistory(JSON.stringify([{ question: 1, guidance: "x" }])), []);

  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /\/models\/gemini-3\.1-flash-lite:generateContent/);
    assert.match(String(init.body), /Klausimas 2 tekstas/);
    assert.match(String(init.body), /Užuomina 9/);
    assert.match(String(init.body), /Kodėl/);
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"guidance":"Pagalvok dar kartą.","parts":[]}' }] } }] });
  });

  await createStartingHelp({ subject: "Matematika", description: "3 užduotis", details: null, mode: "followup", part: "3", question: "Kodėl?", history });
});

test("learning hints and both tutor steps use the text model", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const guidance = "Pagalvok, nuo ko galėtum pradėti.";
  const responses = [guidance, guidance, JSON.stringify({ approved: true, offTopic: false })];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /\/models\/gemini-3\.1-flash-lite:generateContent/);
    return Response.json({ candidates: [{ content: { parts: [{ text: responses.shift() }] } }] });
  });

  const hint = await createLearningGuidance({
    subject: "Matematika", description: "3 užduotis", details: null, needsWork: ["3"], reason: "did-not-understand",
    question: "Nuo ko pradėti?",
  });
  const tutor = await createSubjectTutor({ subject: "Matematika", question: "Kas yra lyginis skaičius?", history: [] });

  assert.equal(hint, guidance);
  assert.equal(tutor, guidance);
  assert.equal(fetch.mock.callCount(), 3);
});

test("negative-verdict verifier uses its configured model and high image detail", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_VERIFIER_MODEL = "test-verifier";
  t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    assert.match(String(url), /test-verifier/);
    assert.match(String(init.body), /mediaResolution/);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ done: true, canVerifyCorrectness: true, correct: false, summary: "Patikrink.", debug: { taskTextVisibility: "clear", handwritingLegibility: "clear", checks: [{ part: "U209 b)", verdict: "incorrect", questionRead: "sąlyga", answerRead: "6", reason: "neatitinka" }], notes: [] } }) }] } }] });
  });
  const verdict = await verifyIncorrectHomeworkImages({
    images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }], subject: "Matematika", description: "U209", details: null,
  });
  assert.equal(verdict.debug.model, "test-verifier");
  assert.equal(verdict.debug.checks[0]?.part, "U209 b)");
  assert.deepEqual(verdict.debug.notes, []);
  delete process.env.GEMINI_VERIFIER_MODEL;
});

test("negative-verdict verifier defaults to an independent Pro model", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  delete process.env.GEMINI_VERIFIER_MODEL;
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    const model = String(url).match(/models\/([^:]+)/)?.[1] ?? "";
    models.push(model);
    const body = JSON.parse(String(init.body));
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"done":true,"canVerifyCorrectness":true,"correct":false,"summary":"Patikrink."}' }] } }] });
  });
  const verdict = await verifyIncorrectHomeworkImages({
    images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }], subject: "Matematika", description: "U209", details: null,
  });
  assert.deepEqual(models, ["gemini-3.1-pro-preview"]);
  assert.equal(verdict.debug.model, "gemini-3.1-pro-preview");
});

test("manual task text reaches AI intact even when homework details are present", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const manualTaskText = "a".repeat(2_000);
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const prompt = body.contents[0].parts.find((part: { text?: string }) => part.text)?.text ?? "";
    assert.match(prompt, new RegExp(`Rankiniu būdu patikslinta užduoties sąlyga: ${manualTaskText}$`));
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"done":true,"canVerifyCorrectness":true,"correct":true,"summary":"Gerai."}' }] } }] });
  });
  await evaluateHomeworkImages({
    images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }],
    subject: "Matematika", description: "Užduotis", details: "Mokytojo informacija", manualTaskText,
  });
});

test("Gemini retains individually labelled feedback for every visible task part", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const goodParts = Array.from({ length: 12 }, (_, index) => `${index + 1} — teisinga`);
  const needsWork = Array.from({ length: 8 }, (_, index) => `${index + 13} — pasitikrink`);
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ done: true, canVerifyCorrectness: true, correct: false, summary: "Patikrink pažymėtas dalis.", goodParts, needsWork }) }] } }],
  }));

  const verdict = await evaluateHomeworkImages({
    images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }],
    subject: "Istorija",
    description: "Pratimai",
    details: null,
  });

  assert.deepEqual(verdict.goodParts, goodParts);
  assert.deepEqual(verdict.needsWork, needsWork);
});

test("AI refuses to judge answers when the task evidence is missing or omitted", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify({
      done: true,
      correct: true,
      summary: "Atrodo gerai.",
      goodParts: ["U209 — teisinga"],
    }) }] } }],
  }));

  const verdict = await evaluateHomeworkImages({
    images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }],
    subject: "Matematika",
    description: "U209–U211",
    details: null,
  });

  const { debug, ...result } = verdict;
  assert.deepEqual(result, {
    done: true,
    correct: null,
    canVerifyCorrectness: false,
    needsClearerPhoto: false,
    summary: "Kad galėčiau patikrinti atsakymus, įkelk aiškią užduočių puslapio nuotrauką, kur matosi klausimai ir visi skaičiai.",
    goodParts: [],
    needsWork: [],
  });
  assert.equal(debug.taskTextVisibility, "unknown");
  assert.match(debug.rawResponse, /Atrodo gerai/);
});

const gradingInput = {
  images: [{ imageBytes: new Uint8Array([1]), mimeType: "image/jpeg" }],
  subject: "Matematika",
  description: "K39",
  details: null,
};

function assessment(correct = false, questionRead = "12 km/h, 3 km/h greičiau, susitiko po 2 valandų", answerRead = "54 km") {
  return {
    done: true,
    canVerifyCorrectness: true,
    correct,
    summary: correct ? "Teisinga." : "Patikrink K39.",
    goodParts: correct ? ["K39 — teisinga"] : [],
    needsWork: correct ? [] : ["K39 — patikrink"],
    debug: {
      taskTextVisibility: "clear",
      handwritingLegibility: "clear",
      assignedParts: ["K39"],
      checks: [{ part: "K39", verdict: correct ? "correct" : "incorrect", questionRead, answerRead, reason: "Perskaityta sąlyga." }],
      notes: [],
    },
  };
}

function geminiResponse(value: unknown) {
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] });
}

test("a false allegation is rejected, with the independent reading saved only for parents", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const models: string[] = [];
  const originalInputs: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    models.push(String(url).match(/models\/([^:]+)/)?.[1] ?? "");
    originalInputs.push(JSON.parse(String(init.body)).contents);
    if (models.length === 1) return geminiResponse(assessment(false, "12 km/h, 5 km/h greičiau, 4 valandos, 120 km"));
    if (models.length === 2) return geminiResponse(assessment(true));
    return geminiResponse(assessment(true, "neįskaitoma"));
  });

  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.deepEqual(models, ["gemini-3.8-flash", "gemini-3.1-pro-preview", "gemini-3.8-flash"]);
  assert.deepEqual(originalInputs[0], originalInputs[1]);
  assert.equal(result.correct, null);
  assert.equal(result.needsClearerPhoto, false);
  assert.deepEqual(result.needsWork, []);
  assert.equal(result.debug.initialAssessmentRejected, true);
  assert.equal(result.debug.verification?.checks[0].verdict, "correct");
  assert.match(result.debug.verification?.checks[0].questionRead ?? "", /2 valandų/);

  const item = homework("rejected-allegation");
  repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/k39.jpg"],
    aiDone: result.done, aiCorrect: result.correct, aiCanVerifyCorrectness: result.canVerifyCorrectness,
    aiDebug: JSON.stringify(result.debug),
  }, 0);
  const saved = repo.getSubmission("kid", item.id)!;
  const child = submissionView(saved);
  const parent = submissionView(saved, true);
  assert.equal(child.aiDebug, null);
  assert.deepEqual(child.aiReadings, []);
  assert.equal(parent.aiDebug?.initialAssessmentRejected, true);
  assert.equal(parent.aiDebug?.verification?.model, "gemini-3.1-pro-preview");
  assert.equal(parent.aiDebug?.verification?.checks[0].answerRead, "54 km");
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { SubmissionEvidence } = await import("../src/components/submission-evidence");
  const markup = renderToStaticMarkup(createElement(SubmissionEvidence, { submission: parent }));
  assert.match(markup, /vertinimas atmestas/);
  assert.match(markup, /Nepriklausomas pakartotinis vertinimas/);
  assert.match(markup, /K39 — teisinga/);
});

test("independently confirmed correct evidence resolves a false allegation", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_VISION_THINKING_LEVEL = " high ";
  process.env.GEMINI_VERIFIER_THINKING_LEVEL = "low";
  t.after(() => {
    delete process.env.GEMINI_VISION_THINKING_LEVEL;
    delete process.env.GEMINI_VERIFIER_THINKING_LEVEL;
  });
  const thinkingLevels: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    thinkingLevels.push(body.generationConfig.thinkingConfig.thinkingLevel);
    return geminiResponse(thinkingLevels.length === 1 ? assessment(false, "neteisingai perskaityta") : assessment(true));
  });

  const result = await evaluateHomeworkSubmission(gradingInput);

  assert.deepEqual(thinkingLevels, ["HIGH", "LOW", "HIGH"]);
  assert.equal(result.correct, true);
  assert.equal(result.debug.initialAssessmentRejected, true);
  assert.ok(result.debug.focusedRecheck);
});

test("matching exercise IDs cannot confirm different questions, answers, or operators", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  for (const [first, second] of [
    [assessment(), assessment(false, "12 km/h, 5 km/h greičiau, 4 valandos, 120 km")],
    [assessment(), assessment(false, undefined, "59 km")],
    [assessment(false, "12 + 3"), assessment(false, "12 - 3")],
    [assessment(false, "1 2"), assessment(false, "12")],
    [assessment(false, "neįskaitoma"), assessment(false, "neįskaitoma")],
    [assessment(false, "a".repeat(2_001)), assessment(false, "a".repeat(2_001))],
  ]) {
    let requests = 0;
    const mock = t.mock.method(globalThis, "fetch", async () => geminiResponse(requests++ === 0 ? first : second));
    const result = await evaluateHomeworkSubmission(gradingInput);
    assert.equal(requests, 2);
    assert.equal(result.correct, null);
    assert.deepEqual(result.needsWork, []);
    mock.mock.restore();
  }
});

test("only independent agreement on the full evidence retains a negative verdict", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async () => geminiResponse(assessment()));
  const result = await evaluateHomeworkSubmission({ ...gradingInput, manualTaskText: "Patikslinta sąlyga" });
  assert.equal(result.correct, false);
  assert.deepEqual(result.needsWork, ["K39 — patikrink"]);
  assert.equal(result.debug.initialAssessmentRejected, false);
  assert.equal(result.debug.verification?.model, "gemini-3.1-pro-preview");
});

test("matching evidence retains a confirmed part when another part differs", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const first = assessment(false, "K39: 12 + 3.", "15");
  first.needsWork = ["K39 — pasitikrink veiksmą", "K40 — pasitikrink"];
  first.debug.checks.push({ part: "K40", verdict: "incorrect", questionRead: "8 + 2", answerRead: "11", reason: "Patikrink." });
  const second = assessment(false, "K39: 12 + 3", "15");
  second.debug.checks.push({ part: "K40", verdict: "incorrect", questionRead: "8 + 2", answerRead: "neįskaitoma", reason: "Patikrink." });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => geminiResponse(requests++ === 0 ? first : second));
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(result.correct, false);
  assert.deepEqual(result.needsWork, ["K39 — pasitikrink veiksmą"]);
  assert.equal(result.debug.checks.length, 2);
  assert.equal(result.debug.confirmedChecks?.length, 1);
});

test("a question number prefix can differ while mathematical content remains checked", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const first = assessment(false, "2 (5). ___ Dan and Lisa watch TV?", "Does");
  const second = assessment(false, "___ Dan and Lisa watch TV?", "Does");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => geminiResponse(requests++ === 0 ? first : second));
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(result.correct, false);
});

test("verifier failure offers a retry without blaming the photo or child", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  let requests = 0;
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    if (requests === 1) return geminiResponse(assessment());
    return Response.json({ error: { message: "unavailable model" } }, { status: 400 });
  });
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(result.correct, null);
  assert.equal(result.needsClearerPhoto, false);
  assert.deepEqual(result.needsWork, []);
  assert.match(result.summary, /dar kartą/);
});

test("an exhausted grading deadline does not start another AI call", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  const start = Date.now();
  let now = start;
  let requests = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    now = start + 75_000;
    return geminiResponse(assessment());
  });

  const result = await evaluateHomeworkSubmission(gradingInput);

  assert.equal(requests, 1);
  assert.equal(result.correct, null);
  assert.deepEqual(result.needsWork, []);
  assert.match(result.summary, /dar kartą/);
});

test("the primary model cannot serve as its own independent verifier", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_VERIFIER_MODEL = "gemini-3.8-flash";
  t.after(() => {
    delete process.env.GEMINI_VERIFIER_MODEL;
  });
  t.mock.method(console, "error", () => {});
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return geminiResponse(assessment());
  });
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(requests, 1);
  assert.equal(result.correct, null);
  assert.deepEqual(result.needsWork, []);
});

test("correct work needs only the primary model and still completes automatically", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return geminiResponse(assessment(true));
  });
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(requests, 1);
  assert.equal(result.correct, true);
  const item = homework("primary-approved");
  repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/correct.jpg"], aiDone: result.done, aiCorrect: result.correct }, 0);
  assert.ok(repo.getHomeworkById(item.id)?.done_at);
});

test("older rejected assessments remain marked as rejected and hidden from child corrections", () => {
  const item = homework("legacy-rejected");
  repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/old.jpg"], aiDone: true, aiCorrect: null,
    aiDebug: JSON.stringify({ ...assessment().debug, model: "gemini-2.5-flash", notes: ["Pakartotinis patikrinimas (gemini-3.8-flash) nepatvirtino tų pačių klaidų."], verificationRawResponse: "old verification" }),
  }, 0);
  const saved = repo.getSubmission("kid", item.id)!;
  assert.equal(submissionView(saved, true).aiDebug?.initialAssessmentRejected, true);
  assert.deepEqual(submissionView(saved).aiReadings, []);
});

test("tutor usage is limited per child and resets after an hour", () => {
  const start = 2_000_000_000_000;
  for (let i = 0; i < 30; i++) assert.equal(repo.consumeTutorRequest("kid", start + i), true);
  assert.equal(repo.consumeTutorRequest("kid", start + 30), false);
  assert.equal(repo.consumeTutorRequest("parent", start + 30), true);
  assert.equal(repo.consumeTutorRequest("kid", start + 3_600_000), true);
  assert.equal(repo.consumeTutorRequest("kid", start + 3_600_001), true);
});

test("tutor exchanges preserve conversation context for analysis", () => {
  const history = [{ question: "Kas yra trupmena?", guidance: "Tai visumos dalis." }];
  repo.saveTutorExchange({
    conversationId: "conversation-test", userId: "kid", subject: "math",
    question: "O vardiklis?", guidance: "Jis rodo dalių skaičių.", history,
  });
  const row = getDb().prepare("SELECT * FROM tutor_exchanges WHERE conversation_id = ?").get("conversation-test")!;
  assert.equal(row.user_id, "kid");
  assert.equal(row.subject, "math");
  assert.equal(row.question, "O vardiklis?");
  assert.equal(row.guidance, "Jis rodo dalių skaičių.");
  assert.deepEqual(JSON.parse(row.history_json as string), history);
  assert.ok(row.created_at);
});

test("frequency scales preserve agreement and distinguish conflicting clues and answers", async () => {
  const { reconcileExercises } = await import("../src/lib/exercise-progress");
  const check = {
    part: "2 (2)", questionRead: "2 The classes are fun. (■■■■■■)", answerRead: "we have classes always",
    verdict: "incorrect" as const, reason: "",
  };
  const first = { model: "primary", checks: [check] };
  function result(clue: string, answer = check.answerRead) {
    const second = { ...check, part: "2 2", questionRead: "2 The classes are fun. " + clue, answerRead: answer };
    return reconcileExercises(first, { model: "verifier", checks: [second] })[0];
  }

  assert.equal(result("(6/6 boxes)").action, "revise");
  assert.equal(result("(6/6 boxes)").question, check.questionRead);
  assert.equal(result("(5/6 boxes)").status, "disputed");
  assert.equal(result("(6/7 boxes)").status, "disputed");
  assert.equal(result("(6/6 boxes)", "we always have classes").action, "clarify");
});

test("reopening an English worksheet derives confirmed progress, one action, and omitted parts from stored evidence", async () => {
  const { englishWorksheet } = await import("./english-exercises.mjs");
  const { nextExercise } = await import("../src/lib/exercise-progress");
  const item = homework("english-exercise-review");
  const first = englishWorksheet(false);
  const second = englishWorksheet(true);
  const debug = { ...first.debug, model: "primary", verification: { ...second.debug, model: "verifier" } };
  repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"],
    aiDone: false, aiCorrect: false, aiDebug: JSON.stringify(debug), aiNeedsWork: first.needsWork }, 0);
  const saved = repo.getSubmission("kid", item.id)!;
  const read = () => submissionView(repo.getSubmission("kid", item.id)!);
  assert.deepEqual(read().exercises.map(item => [item.status, item.action]), [
    ["correct", null], ["incorrect", "revise"], ["conflicting", "clarify"], ["unchecked", "recheck"],
  ]);
  assert.equal(read().knownScope, true);
  assert.equal(nextExercise(read().exercises)?.part, "2 (2)");
  const identity = { submissionId: saved.id, revision: 1, key: "2-2", attempt: 1 };
  const deadline = Date.now() + 60_000;
  assert.ok(repo.claimExerciseRetry(identity, deadline, "Do", 0));
  assert.equal(repo.claimExerciseRetry(identity, deadline, "Do", 0), false);
  assert.equal(nextExercise(read().exercises)?.retry, "pending");
  const result = { status: "correct" as const, evidence: null, photo: null, hint: "" };
  assert.ok(repo.finishExerciseRetry(identity, 0, result, false));
  assert.equal(nextExercise(read().exercises)?.action, "clarify");
  assert.deepEqual(read().exercises.map(item => item.status), ["correct", "correct", "conflicting", "unchecked"]);

  const timeout = { ...identity, key: "2-3" };
  assert.ok(repo.claimExerciseRetry(timeout, Date.now() - 1, "Does", 0));
  assert.equal(read().exercises[2].retry, "inconclusive");
  assert.ok(repo.finishExerciseRetry(timeout, 0, result, true));
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);
  assert.equal(read().exercises[0].status, "correct");

  const stale = { ...identity, key: "2-4" };
  assert.ok(repo.claimExerciseRetry(stale, deadline, "", 0));
  assert.ok(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/replacement.jpg"],
    expectedRevision: 1, aiDone: false, aiDebug: JSON.stringify(debug) }, 0));
  assert.equal(repo.finishExerciseRetry(stale, 0, result, true), false);
  assert.equal(read().revision, 2);
  assert.equal(read().exercises[3].attempt, 0);
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);
});

test("matching correct readings without a known assignment scope leave the worksheet open", async t => {
  process.env.GEMINI_API_KEY = "test-key";
  const sample = assessment(true);
  sample.debug.assignedParts = [];
  t.mock.method(globalThis, "fetch", async () => geminiResponse(sample));
  const result = await evaluateHomeworkSubmission(gradingInput);
  assert.equal(result.correct, null);
  assert.deepEqual(result.goodParts, ["K39 — teisinga"]);
});

test("long worksheets retain readings beyond twenty, truncation disables whole-assignment approval", async t => {
  process.env.GEMINI_API_KEY = "test-key";
  const { MAX_EXERCISES } = await import("../src/lib/exercise-progress");
  const large = assessment(true);
  const sample = large.debug.checks[0];
  large.debug.checks = Array.from({ length: MAX_EXERCISES + 1 }, (_, index) => ({ ...sample, part: String(index + 1) }));
  t.mock.method(globalThis, "fetch", async () => geminiResponse(large));
  const result = await evaluateHomeworkImages(gradingInput);
  assert.equal(result.debug.checks.length, MAX_EXERCISES);
  assert.equal(result.correct, null);
});

test("number clarification opens directly for matching questions and recovers a saved recheck under the old U-prefixed key", () => {
  const item = homework("handwritten-numbers");
  const question = "Parašykite tris didžiausius dviženklius skaičius, kurie yra skaičiaus 7 kartotiniai.";
  const primary = { model: "primary", assignedParts: ["U343 a)"], checks: [{
    part: "U343 a)", questionRead: question, answerRead: "89, 97, 84", verdict: "incorrect",
  }] };
  const verification = { model: "verifier", assignedParts: ["343 a)"], checks: [{
    part: "343 a)", questionRead: question, answerRead: "98, 91, 84", verdict: "correct",
  }] };

  repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/numbers.jpg"], aiDone: true, aiCorrect: null,
    aiDebug: JSON.stringify({ ...primary, verification }),
  }, 0);
  const saved = repo.getSubmission("kid", item.id)!;
  const read = () => submissionView(saved);
  assert.equal(read().knownScope, true);
  assert.deepEqual(read().exercises.map(part => [part.key, part.action]), [["343-a", "clarify"]]);

  const id = { submissionId: saved.id, revision: 1, key: "u343-a", attempt: 1 };
  assert.ok(repo.claimExerciseRetry(id, Date.now() + 60_000, "", 0));
  assert.ok(repo.finishExerciseRetry(id, 0, {
    status: "inconclusive", evidence: JSON.stringify([primary, verification]), hint: "", photo: null,
  }, false));
  const [part] = read().exercises;
  assert.equal(part.action, "clarify");
  assert.equal(part.attempt, 1);
  assert.equal(part.question, question);
});

test("the saved photo checklist needs two readings even when the primary is all-correct", async (t) => {
  const { evaluateHomeworkChecklist } = await import("../src/lib/ai");
  const calls: string[] = [];
  let agree = false;
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls.push(url);
    const verifier = url.includes("gemini-3.1-pro-preview");
    const result = {
      done: true, correct: true, canVerifyCorrectness: true,
      debug: {
        assignedParts: ["p. 21, 33b"],
        checks: [{
          part: "p. 21, 33b", verdict: "correct",
          questionRead: verifier && !agree ? "Kiek yra 8 + 4?" : "Kiek yra 8 + 9?",
          answerRead: "17",
        }],
      },
    };
    return geminiResponse(result);
  });

  const disagreement = await evaluateHomeworkChecklist(gradingInput, "photo-disagreement");
  assert.equal(calls.length, 2);
  assert.equal(disagreement.evaluation?.correct, null);
  assert.equal(disagreement.checklist.exercises[0].status, "needs_input");
  assert.equal(disagreement.checklist.exercises[0].questionConfirmed, false);

  agree = true;
  const agreement = await evaluateHomeworkChecklist(gradingInput, "photo-agreement");
  assert.equal(calls.length, 4);
  assert.equal(agreement.evaluation?.correct, true);
  assert.equal(agreement.checklist.exercises[0].status, "correct");
});

test("word coloring checks each numbered sentence and compares marks on every printed word", async (t) => {
  const { evaluateHomeworkChecklist } = await import("../src/lib/ai");
  const { buildPhotoChecklist, editChecklist, mergePhotoChecklist } = await import("../src/lib/homework-checklist");
  const description = "Atlikti 3 užduotį p.82";
  const instruction = "Perskaitykite sakinius, skirtingomis spalvomis pažymėkite daiktavardžius, veiksmažodžius ir būdvardžius.";
  const sentences = [
    "Tėčio automobilis stovi kieme.",
    "Mažas katinėlis bėga per purų sniegą.",
    "Mergaitė stato smėlio pilį.",
    "Vasarą keliausime prie jūros.",
    "Vaikai valgė gardžius sumuštinius.",
  ];
  const legend = [
    { color: "geltona", label: "daiktavardžius" },
    { color: "oranžinė", label: "veiksmažodžius" },
    { color: "žalia", label: "būdvardžius" },
  ];
  let grouped = false;
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const verifier = url.includes("gemini-3.1-pro-preview");
    const marks = [
      [verifier ? "nepažymėta" : "geltona", "geltona", "oranžinė", "geltona"],
      ["žalia", "geltona", "oranžinė", "žalia", "žalia", "geltona"],
      ["geltona", "oranžinė", "geltona", "geltona"],
      ["geltona", "oranžinė", "nepažymėta"],
      ["geltona", "oranžinė", "žalia", "geltona"],
    ];
    const checks: Record<string, unknown>[] = sentences.map((sentence, index) => ({
      part: verifier ? `p. 82, 3 užd. ${index + 1} sakinys` : `3.${index + 1}`,
      questionRead: `${instruction} ${sentence}`,
      verdict: index === 1 ? "incorrect" : "correct",
      wordColoring: { sentence, legend: verifier ? [...legend].reverse() : legend,
        marks: marks[index], review: index === 1 ? [4] : [] },
    }));
    if (verifier && grouped) {
      checks.splice(0, checks.length, { part: "p. 82, 3", questionRead: instruction, answerRead: "Pažymėti žodžiai.", verdict: "correct" });
    }

    return geminiResponse({ done: true, correct: false, canVerifyCorrectness: true,
      debug: { checks, assignedParts: checks.map(check => check.part) } });
  });

  const input = { ...gradingInput, description, details: null };
  const { checklist } = await evaluateHomeworkChecklist(input, "word-coloring");
  const ids = sentences.map((_, index) => `p-82-3-${index + 1}`);
  assert.deepEqual(checklist.exercises.map(exercise => exercise.id), ids);
  assert.deepEqual(checklist.exercises.map(exercise => exercise.status),
    ["needs_input", "incorrect", "correct", "needs_input", "correct"]);
  assert.ok(checklist.exercises.every(exercise => exercise.wordColoring && exercise.questionConfirmed));
  assert.deepEqual(checklist.exercises[0].coloring?.marks, [null, "geltona", "oranžinė", "geltona"]);
  assert.deepEqual(checklist.exercises[3].coloring?.marks, [null, null, null, null]);
  assert.equal(checklist.exercises[4].coloring?.sentence, sentences[4]);
  assert.match(checklist.exercises[1].hint, /„per“/);
  assert.match(checklist.exercises[1].question, /Spalvų reikšmės – geltona – daiktavardžius/);
  assert.match(checklist.exercises[0].hint, /neaiškiai matyti.*„Tėčio“/);

  const old = editChecklist(buildPhotoChecklist(description, null, null), [], [], true)!;
  const refined = mergePhotoChecklist(old, checklist, description);
  assert.deepEqual(refined.exercises.map(exercise => exercise.id), ids);
  assert.equal(refined.scope, "child");

  grouped = true;
  const fallback = await evaluateHomeworkChecklist(input, "word-coloring-grouped");
  assert.deepEqual(fallback.checklist.exercises.map(exercise => exercise.id), ids);
  assert.ok(fallback.checklist.exercises.every(exercise => exercise.status === "needs_input"));
  assert.ok(fallback.checklist.exercises.every(exercise => !exercise.coloring));
  assert.equal(fallback.checklist.scope, "unconfirmed");
});

test("comparison signs and ordinary answer lines stay in the plain answer editor", async (t) => {
  const { evaluateHomeworkChecklist } = await import("../src/lib/ai");
  const { hasSentenceBlanks } = await import("../src/lib/fill-blanks");
  const { sanitizeFreeText } = await import("../src/lib/sanitize");
  const prompt = "Palyginkite skaičius, vietoj kvadratėlio parašydami ženklą >, < arba =.";
  const filled = prompt + " a) 13/11 > 1;";
  const box = prompt + " a) 13/11 _____ 1;";
  const calculation = "Apskaičiuokite. 12 + 8 = _____";
  process.env.GEMINI_API_KEY = "test-key";

  t.mock.method(globalThis, "fetch", async (url: string) => {
    const verifier = url.includes("gemini-3.1-pro-preview");
    const sign = { questionRead: filled, answerRead: ">" };
    const line = { questionRead: box, answerRead: ">", blankAnswers: [">"] };
    const checks = [
      { part: "U365 a)", verdict: "correct", ...(verifier ? line : sign) },
      { part: "U366 a)", verdict: "correct", ...(verifier ? sign : line) },
      { part: "U367", verdict: "incorrect", questionRead: calculation, answerRead: "19" },
    ];

    return geminiResponse({
      done: true, correct: false, canVerifyCorrectness: true,
      debug: { assignedParts: checks.map(check => check.part), checks },
    });
  });

  const { checklist } = await evaluateHomeworkChecklist({ ...gradingInput, description: "U365–U367" }, "comparisons");
  assert.deepEqual(checklist.exercises.map(row => row.question), [filled, box, calculation]);
  assert.deepEqual(checklist.exercises.map(row => row.status), ["needs_input", "needs_input", "incorrect"]);
  assert.ok(checklist.exercises.every(row => row.blankAnswers === undefined));
  assert.equal(sanitizeFreeText(`<b>${filled}</b>`), filled);

  // Old checklists recorded an empty array or null placeholders even for math.
  assert.equal(hasSentenceBlanks(filled, []), false);
  assert.equal(hasSentenceBlanks(box, [null]), false);
  assert.equal(hasSentenceBlanks("13/11 ___ 1", [">"]), false);
  assert.equal(hasSentenceBlanks(calculation), false);
});

test("sentence blanks keep their positions and prefill only agreed handwriting", async (t) => {
  const { evaluateHomeworkChecklist } = await import("../src/lib/ai");
  const { parseDebug } = await import("../src/lib/assessment-evidence");
  const question = "Suskliaustus veiksmažodžius parašykite tinkama forma. 1. Kol (užlipti) _____ laiptais, (nuskambėti) _____ skambutis.";
  const secondQuestion = "Suskliaustus veiksmažodžius parašykite tinkama forma. 2. Mes šiemet (atostogauti) _____ Nidoje.";
  const thirdQuestion = "Suskliaustus veiksmažodžius parašykite tinkama forma. 3. Varnas varnui akies (nekirsti) _____.";
  process.env.GEMINI_API_KEY = "test-key";
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const verifier = url.includes("gemini-3.1-pro-preview");
    return geminiResponse({ done: true, correct: true, canVerifyCorrectness: true, debug: {
      assignedParts: ["p. 82, 8.1", "p. 82, 8.2", "p. 82, 8.3"],
      checks: [
        { part: "p. 82, 8.1", questionRead: question, blankAnswers: ["užlipo", verifier ? null : "nuskamba"], verdict: "correct" },
        { part: "p. 82, 8.2", questionRead: secondQuestion, blankAnswers: verifier ? ["atostogausime", "extra"] : ["atostogausime"], verdict: "correct" },
        { part: "p. 82, 8.3", questionRead: verifier ? thirdQuestion : thirdQuestion.replace(" _____", ""),
          blankAnswers: ["nekirs"], verdict: "correct" },
      ],
    } });
  });

  const { checklist, evaluation } = await evaluateHomeworkChecklist({ ...gradingInput, description: "p. 82, 8" }, "fill-blanks");
  assert.deepEqual(checklist.exercises.map(exercise => exercise.status), ["needs_input", "needs_input", "needs_input"]);
  assert.equal(checklist.exercises[0].question, question);
  assert.equal(checklist.exercises[0].questionConfirmed, true);
  assert.deepEqual(checklist.exercises[0].blankAnswers, ["užlipo", null]);
  assert.deepEqual(checklist.exercises[1].blankAnswers, [null]);
  assert.equal(checklist.exercises[2].questionConfirmed, false);
  assert.equal(checklist.exercises[2].question, thirdQuestion);
  assert.deepEqual(checklist.exercises[2].blankAnswers, [null]);
  assert.equal(evaluation?.correct, null);
  assert.deepEqual(parseDebug(JSON.stringify(evaluation?.debug))?.checks[0].blankAnswers, ["užlipo", "nuskamba"]);
});

test("photo checklist keeps page-specific exercises and protects missing school pages", async () => {
  const { buildPhotoChecklist, checklistComplete, editChecklist } = await import("../src/lib/homework-checklist");
  const buildReading = (model: string, labels: string[]) => ({
    model,
    rawResponse: "",
    notes: [],
    taskTextVisibility: "clear" as const,
    handwritingLegibility: "clear" as const,
    assignedParts: labels,
    checks: labels.map(part => ({ part, verdict: "correct" as const, questionRead: "Kiek yra 8 + 4?", answerRead: "12", reason: "" })),
  });
  const primary = buildReading("primary", ["p. 21, 33b", "p. 22, 33b"]);
  const verifier = buildReading("verifier", ["page 21, 33 b)", "p. 22, 33b"]);
  const checklist = buildPhotoChecklist("Atlik p. 21–23.", primary, verifier);

  assert.deepEqual(checklist.exercises.map(({ id, status }) => [id, status]), [
    ["p-21-33-b", "correct"], ["p-22-33-b", "correct"], ["p-23", "needs_input"],
  ]);
  assert.equal(checklistComplete(checklist), false);
  assert.equal(editChecklist(checklist, [], ["p-23"], true)?.exercises[2].removalRequested, true);

  const expanded = editChecklist(checklist, ["p. 23, 50"], [], true)!;
  assert.equal(expanded.scope, "child");
  assert.deepEqual(expanded.exercises.map(exercise => exercise.id), ["p-21-33-b", "p-22-33-b", "p-23", "p-23-50"]);
  assert.equal(checklistComplete(expanded), false);
});

test("a numbered worksheet keeps the school scope and a single level of rows across photo attempts", async () => {
  const { buildPhotoChecklist, checklistComplete, editChecklist, mergePhotoChecklist, repairPhotoChecklist } =
    await import("../src/lib/homework-checklist");
  const note = "Mokinio veiklos sąsiuvinyje atlikti 3,4,5 užduotis p.82";
  const evidence = (model: string, parts: string[]) => ({
    model,
    rawResponse: "",
    notes: [],
    taskTextVisibility: "clear" as const,
    handwritingLegibility: "clear" as const,
    assignedParts: parts,
    checks: parts.map(part => ({
      part, verdict: "correct" as const, answerRead: "garsiai",
      questionRead: "Įrašykite tinkamą žodį. Vaikai _____ (kaip?) juokiasi koridoriuje.", reason: "",
    })),
  });
  const split = evidence("primary", ["3", "4.1", "4.2", "4.3", "4.4", "5. Kaitomųjų kalbos dalių skaičius"]);
  const whole = evidence("verifier", ["p. 82, 3", "p. 82, 4", "p. 82, 5"]);
  const mismatch = buildPhotoChecklist(note, split, whole);
  assert.deepEqual(mismatch.exercises.map(({ id, status, required }) => [id, status, required]), [
    ["p-82-3", "correct", true], ["p-82-4", "needs_input", true], ["p-82-5", "needs_input", true],
  ]);
  assert.equal(checklistComplete(mismatch), false);
  assert.equal(editChecklist(mismatch, ["4.1"], [], false), null);

  const expected = ["p-82-3", "p-82-4-1", "p-82-4-2", "p-82-4-3", "p-82-4-4", "p-82-5"];
  const parts = ["3", "4.1", "4.2", "4.3", "4.4", "5"];
  const agreed = buildPhotoChecklist("Atlik p. 82, 3–5.", evidence("primary", parts),
    evidence("verifier", parts.map(part => "p. 82, " + part)));
  assert.deepEqual(agreed.exercises.map(exercise => exercise.id), expected);
  assert.equal(checklistComplete(agreed), true);
  assert.deepEqual(mergePhotoChecklist(mismatch, agreed, note).exercises.map(exercise => exercise.id), expected);
  assert.deepEqual(mergePhotoChecklist(agreed, mismatch, note).exercises.map(exercise => exercise.id), expected);
  const groupedError = { ...mismatch, exercises: mismatch.exercises.map(exercise => exercise.id === "p-82-4"
    ? { ...exercise, status: "incorrect" as const, checkedBy: "photos" as const }
    : exercise) };
  const conflicting = mergePhotoChecklist(agreed, groupedError, note);
  assert.equal(checklistComplete(conflicting), false);
  assert.ok(conflicting.exercises.filter(exercise => exercise.id.startsWith("p-82-4-"))
    .every(exercise => exercise.status === "needs_input"));

  const missing = buildPhotoChecklist(note, whole, evidence("verifier", ["p. 82, 3", "p. 82, 4", "p. 83, 5"]));
  assert.equal(missing.exercises.find(exercise => exercise.id === "p-82-5")?.status, "needs_input");
  assert.equal(checklistComplete(missing), false);

  const legacy = buildPhotoChecklist("", split, whole);
  assert.ok(legacy.exercises.length > 3);
  assert.deepEqual(repairPhotoChecklist(legacy, note).exercises.map(exercise => exercise.id), [
    "p-82-3", "p-82-4", "p-82-5",
  ]);
  assert.equal(repairPhotoChecklist({ ...legacy, version: 1 }, note).exercises.length, legacy.exercises.length);
});

test("a multi-page workbook restores saved marks from equivalent labels without grading grouped rows", async () => {
  const { buildPhotoChecklist } = await import("../src/lib/homework-checklist");
  const description = "Pabaigti pratimus sąsiuvinyje – 6,8,10 ir 11 p.87-88. Pakartoti nosinių raidžių rašybą.";
  const item = repo.upsertHomeworkItem({
    sourceId: "multi-page-workbook", subject: "Lietuvių kalba", description, dueDate: "2026-12-14",
  }).item;
  const reading = (model: string, parts: [string, string, "correct" | "incorrect"][], assignedParts = parts.map(([part]) => part)) => ({
    model,
    rawResponse: "",
    notes: [],
    taskTextVisibility: "clear" as const,
    handwritingLegibility: "clear" as const,
    assignedParts,
    checks: parts.map(([part, answerRead, verdict]) => ({
      part, verdict, answerRead, questionRead: "Įrašykite tinkamą žodžio formą.", reason: "",
    })),
  });
  const primary = reading("primary", [
    ["p. 86, 6.1", "skaitė", "correct"], ["p. 86, 6.2", "bėgi", "incorrect"],
    ["p. 86, 8.1", "žino", "correct"], ["p. 87, 10.1 (gerą)", "ą", "correct"],
    ["p. 88, 11 (tęsinys)", "ėjo", "correct"],
  ]);
  const verifier = reading("verifier", [
    ["6 (1 sakinys)", "skaitė", "correct"], ["6 (2 sakinys)", "bėgi", "incorrect"],
    ["8.1", "žinau", "correct"], ["10.1", "ą", "correct"], ["11", "ėjo", "correct"],
  ], ["6", "8", "10", "11"]);
  const original = buildPhotoChecklist("p. 87-88", primary, verifier);
  assert.ok(original.exercises.length > 5);
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"],
    aiDebug: JSON.stringify({ ...primary, verification: verifier }),
  }, 0, { checklist: original, expectedChecklistVersion: null, homework: item }), true);

  const saved = repo.getChecklist(repo.getSubmission("kid", item.id)!)!.checklist;
  assert.equal(saved.scope, "unconfirmed");
  assert.deepEqual(saved.exercises.map(({ id, status }) => [id, status]), [
    ["p-86-6-1", "correct"], ["p-86-6-2", "incorrect"], ["p-86-8-1", "needs_input"],
    ["p-87-10", "needs_input"], ["p-88-11", "needs_input"],
  ]);
  assert.deepEqual(buildPhotoChecklist(description, primary, verifier).exercises, saved.exercises);

  const repeated = reading("primary", [["p. 87, 6.1", "skaitė", "correct"], ["p. 88, 6.1", "skaitė", "correct"]]);
  const ambiguous = buildPhotoChecklist(description, repeated, verifier);
  assert.ok(ambiguous.exercises.filter(row => row.id.includes("-6-")).every(row => row.status !== "correct"));
});

test("photo replacement keeps verified rows through a failed reading and completes from the merged checklist", async () => {
  const { buildPhotoChecklist, mergePhotoChecklist } = await import("../src/lib/homework-checklist");
  const description = "Atlikti 6 ir 8 p. 87–88.";
  const item = repo.upsertHomeworkItem({
    sourceId: "retry-multi-page-workbook", subject: "Lietuvių kalba", description, dueDate: "2026-12-14",
  }).item;
  const reading = (model: string, parts: [string, "correct" | "incorrect"][]) => ({
    model,
    rawResponse: "",
    notes: [],
    taskTextVisibility: "clear" as const,
    handwritingLegibility: "clear" as const,
    assignedParts: parts.map(([part]) => part),
    checks: parts.map(([part, verdict]) => ({
      part, verdict, answerRead: "eina", questionRead: "Įrašykite tinkamą žodį.", reason: "",
    })),
  });

  const first = buildPhotoChecklist(description, reading("primary", [["p. 87, 6", "correct"], ["p. 88, 8", "incorrect"]]),
    reading("verifier", [["6", "correct"], ["8", "incorrect"]]));
  const typed = { ...first, exercises: first.exercises.map(row => row.id === "p-88-8"
    ? { ...row, status: "correct" as const, answer: "eina", checkedBy: "text" as const } : row) };
  const stillCorrect = mergePhotoChecklist(typed, first, description);
  assert.deepEqual(stillCorrect.exercises[1], { ...typed.exercises[1], removalRequested: undefined });

  assert.equal(first.scope, "photos");
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/first.jpg"] },
    0, { checklist: first, expectedChecklistVersion: null, homework: item }), true);

  const retry = buildPhotoChecklist(description, reading("primary", [["6", "incorrect"]]), null);
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/blurry.jpg"], expectedRevision: 1 },
    0, { checklist: retry, expectedChecklistVersion: 0, homework: item }), true);

  const afterRetry = repo.getChecklist(repo.getSubmission("kid", item.id)!)!.checklist;
  assert.deepEqual(afterRetry.exercises.map(({ id, status }) => [id, status]), [
    ["p-87-6", "correct"], ["p-88-8", "incorrect"],
  ]);
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const last = buildPhotoChecklist(description, reading("primary", [["p. 88, 8", "correct"]]),
    reading("verifier", [["8", "correct"]]));
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/corrected.jpg"],
    expectedRevision: 2, aiDone: false, aiCorrect: null },
  0, { checklist: last, expectedChecklistVersion: 0, homework: item }), true);

  const submission = repo.getSubmission("kid", item.id)!;
  assert.equal(submission.ai_done, 1);
  assert.equal(submission.ai_correct, 1);
  assert.equal(repo.getHomeworkById(item.id)?.done_source, "ai");
});

test("photo checklist recovers shared text only from a matching sibling on the same page", async () => {
  const { buildPhotoChecklist } = await import("../src/lib/homework-checklist");
  const instruction = "Išrinkite tuos skaičius, kurie dalijasi iš:";
  const prompt = "Duoti skaičiai: 15; 20; 45. " + instruction;
  const target = "p. 21, 12c";
  const sibling = "p. 21, 12a";
  const buildReading = (model: string, questions: [string, string][]) => ({
    model,
    rawResponse: "",
    notes: [],
    taskTextVisibility: "clear" as const,
    handwritingLegibility: "clear" as const,
    assignedParts: questions.map(([part]) => part),
    checks: questions.map(([part, questionRead]) => ({
      part, questionRead, verdict: "correct" as const, answerRead: "20", reason: "",
    })),
  });
  const first = buildReading("primary", [[sibling, prompt + " a) 5;"], [target, "c) 10;"]]);
  const second = buildReading("verifier", [[sibling, instruction + " a) 5;"], [target, instruction + " c) 10;"]]);
  const targetExercise = (primary: typeof first, verifier: typeof second) =>
    buildPhotoChecklist("", primary, verifier).exercises.find(exercise => exercise.name === target)!;

  const recovered = targetExercise(first, second);
  assert.equal(recovered.question, prompt + " c) 10;");
  assert.equal(recovered.questionConfirmed, false);
  assert.equal(recovered.status, "needs_input");

  for (const verifier of [
    buildReading("verifier", [[sibling, instruction + " a) 5;"], [target, instruction + " c) 100;"]]),
    buildReading("verifier", [["p. 22, 12a", instruction + " a) 5;"], [target, instruction + " c) 10;"]]),
    buildReading("verifier", [[target, "c) 10;"]]),
  ]) {
    const unresolved = targetExercise(first, verifier);
    assert.equal(unresolved.question, "c) 10;");
    assert.equal(unresolved.questionConfirmed, false);
    assert.equal(unresolved.status, "needs_input");
  }
});

test("confirming a fully correct unconfirmed checklist completes the homework", async () => {
  const { buildPhotoChecklist, editChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("confirm-correct-checklist");
  const checklist = editChecklist(buildPhotoChecklist("", null, null), ["12a", "12b"], [], false)!;
  checklist.exercises.forEach(exercise => { exercise.status = "correct"; });
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"] }, 0,
    { checklist, expectedChecklistVersion: null, homework: item }), true);
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const submission = repo.getSubmission("kid", item.id)!;
  const confirmed = editChecklist(checklist, [], [], true)!;
  assert.equal(repo.commitChecklistEdit({ homework: item, submission, checklist }, confirmed)?.completed, true);
  assert.equal(repo.getHomeworkById(item.id)?.done_source, "ai");
});

test("exercise removal requires a parent decision and survives replacement", async () => {
  const { buildPhotoChecklist, checklistComplete, editChecklist, mergePhotoChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("removal-approval");
  const initial = editChecklist(buildPhotoChecklist("", null, null), ["33b", "33d"], [], true)!;
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"] }, 0,
    { checklist: initial, expectedChecklistVersion: null, homework: item }), true);
  const submission = repo.getSubmission("kid", item.id)!;
  const state = { homework: item, submission, checklist: initial };
  const requested = editChecklist(initial, [], ["33-b"], false)!;
  assert.equal(requested.exercises.length, 2);
  assert.equal(checklistComplete({ ...requested, exercises: requested.exercises.map(exercise => ({ ...exercise, status: "correct" })) }), false);
  assert.equal(repo.commitChecklistEdit(state, requested)?.completed, false);
  const saved = repo.getChecklist(submission)!.checklist;
  assert.equal(saved.exercises[0].removalRequested, true);
  assert.equal(mergePhotoChecklist(saved, { ...initial, exercises: [initial.exercises[1]] }).exercises[0].removalRequested, true);
  assert.equal(repo.decideChecklistRemoval(state, "33-b", true), null);
  assert.equal(repo.decideChecklistRemoval({ ...state, checklist: saved }, "33-b", false)?.completed, false);
  const rejected = repo.getChecklist(submission)!.checklist;
  assert.equal(rejected.exercises.length, 2);
  assert.equal(rejected.exercises[0].removalRequested, false);
  const again = editChecklist(rejected, [], ["33-b"], false)!;
  assert.equal(repo.commitChecklistEdit({ ...state, checklist: rejected }, again)?.completed, false);
  const pending = repo.getChecklist(submission)!.checklist;
  assert.equal(repo.decideChecklistRemoval({ ...state, checklist: pending }, "33-b", true)?.completed, false);
  assert.deepEqual(repo.getChecklist(submission)!.checklist.exercises.map(exercise => exercise.id), ["33-d"]);
});

test("a changed school assignment never inherits the previous checklist on replacement", async () => {
  const { buildPhotoChecklist, editChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("changed-assignment-checklist");
  const initial = editChecklist(buildPhotoChecklist("", null, null), ["33b"], [], true)!;
  initial.exercises[0].status = "correct";
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/old.jpg"] }, 0,
    { checklist: initial, expectedChecklistVersion: null, homework: item }), true);
  repo.reopenHomework(item.id, "parent");

  const changed = repo.upsertHomeworkItem({
    sourceId: item.source_id, subject: item.subject, description: "Nauja užduotis U45", dueDate: item.due_date,
  }).item;
  const submission = repo.getSubmission("kid", item.id)!;
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/new.jpg"], expectedRevision: submission.revision, aiError: "offline",
  }, changed.completion_version, {
    checklist: null, expectedChecklistVersion: 0, homework: changed,
  }), true);
  const replacement = repo.getSubmission("kid", item.id)!;
  assert.equal(repo.getChecklist(replacement), null);
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const fresh = editChecklist(buildPhotoChecklist("", null, null), ["45a"], [], false)!;
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/newer.jpg"], expectedRevision: replacement.revision,
  }, changed.completion_version, {
    checklist: fresh, expectedChecklistVersion: null, homework: changed,
  }), true);
  const stored = repo.getChecklist(repo.getSubmission("kid", item.id)!)!.checklist;
  assert.deepEqual(stored.exercises.map(exercise => [exercise.id, exercise.status]), [["45-a", "needs_input"]]);
  assert.equal(stored.scope, "unconfirmed");
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const updatedAgain = repo.upsertHomeworkItem({
    sourceId: item.source_id, subject: item.subject, description: "Nauja užduotis U50", dueDate: item.due_date,
  }).item;
  const current = repo.getSubmission("kid", item.id)!;
  const newest = editChecklist(buildPhotoChecklist("", null, null), ["50a"], [], false)!;
  assert.equal(repo.commitSubmission({
    userId: "kid", homeworkId: item.id, imagePaths: ["/latest.jpg"], expectedRevision: current.revision,
  }, updatedAgain.completion_version, {
    checklist: newest, expectedChecklistVersion: stored.version, homework: updatedAgain,
  }), true);
  assert.deepEqual(repo.getChecklist(repo.getSubmission("kid", item.id)!)!.checklist.exercises.map(exercise => exercise.id), ["50-a"]);
});

test("text results cannot complete a changed checklist or a parent-reopened submission", async () => {
  const { buildPhotoChecklist, editChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("text-retry-conflict");
  const original = editChecklist(buildPhotoChecklist("", null, null), ["33b"], [], false)!;
  assert.equal(repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"] }, 0,
    { checklist: original, expectedChecklistVersion: null, homework: item }), true);
  const submission = repo.getSubmission("kid", item.id)!;
  const answers = [{ id: "33-b", answer: "12", question: "Kiek yra 8 + 4?", corrected: false }];
  const grading = { model: "text", results: new Map([["33-b", { status: "correct" as const, hint: "" }]]) };
  const initial = { homework: item, submission, checklist: original };
  const claimed = repo.claimTextCheck(initial, "before-edit", "{}", answers, Date.now() + 60_000)!;

  assert.equal(repo.claimTextCheck(initial, "stale", "{}", answers, Date.now() + 60_000), null);
  const edited = editChecklist(claimed.checklist, [], [], true)!;
  assert.equal(repo.commitChecklistEdit(claimed, edited)?.completed, false);
  assert.equal(repo.finishTextCheck(claimed, "before-edit", ["33-b"], grading), null);
  assert.equal(repo.getChecklist(submission)?.checklist.exercises[0].answer, "12");

  const latest = { ...initial, checklist: repo.getChecklist(submission)!.checklist };
  const second = repo.claimTextCheck(latest, "before-reopen", "{}", answers, Date.now() + 60_000)!;
  repo.markHomeworkDone(item.id, "parent");
  repo.reopenHomework(item.id, "parent");
  assert.equal(repo.finishTextCheck(second, "before-reopen", ["33-b"], grading), null);
  assert.equal(repo.getHomeworkById(item.id)?.done_at, null);

  const reopened = { ...initial, homework: repo.getHomeworkById(item.id)!, checklist: repo.getChecklist(submission)!.checklist };
  const expired = repo.claimTextCheck(reopened, "expired", "{}", answers, Date.now() - 1)!;
  assert.equal(repo.finishTextCheck(expired, "expired", ["33-b"], grading)?.completed, false);
  assert.equal(repo.getChecklist(submission)?.checklist.exercises[0].status, "error");

  const current = { ...reopened, checklist: repo.getChecklist(submission)!.checklist };
  const beforeReplacement = repo.claimTextCheck(current, "before-replacement", "{}", answers, Date.now() + 60_000)!;
  const replacement = { userId: "kid", homeworkId: item.id, imagePaths: ["/new.jpg"], expectedRevision: submission.revision };
  const replacementChecklist = editChecklist(buildPhotoChecklist("", null, null), ["33b"], [], true)!;
  const version = current.homework.completion_version;
  assert.equal(repo.commitSubmission(replacement, version, {
    checklist: replacementChecklist, expectedChecklistVersion: current.checklist.version, homework: current.homework,
  }), false);
  assert.equal(repo.commitSubmission(replacement, version, {
    checklist: replacementChecklist, expectedChecklistVersion: beforeReplacement.checklist.version, homework: current.homework,
  }), true);
  assert.equal(repo.finishTextCheck(beforeReplacement, "before-replacement", ["33-b"], grading), null);

  const next = { ...current, submission: repo.getSubmission("kid", item.id)!, checklist: replacementChecklist };
  const accepted = repo.claimTextCheck(next, "fresh", "{}", answers, Date.now() + 60_000)!;
  assert.equal(repo.finishTextCheck(accepted, "fresh", ["33-b"], grading)?.completed, true);
  assert.equal(repo.getHomeworkById(item.id)?.done_source, "ai");
});

test("question corrections require 80 percent similarity to the original reading", async () => {
  const { buildPhotoChecklist, editChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("question-similarity");
  const checklist = editChecklist(buildPhotoChecklist("", null, null), ["33b"], [], true)!;
  checklist.exercises[0].question = "Kiek yra 8 + 4?";
  checklist.exercises[0].questionConfirmed = true;
  repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"] }, 0,
    { checklist, expectedChecklistVersion: null, homework: item });
  const submission = repo.getSubmission("kid", item.id)!;
  const answer = { id: "33-b", answer: "4", question: "Kiek yra 2 + 2?", corrected: true };
  const makeGrading = (similarity?: number) => ({
    model: "text", results: new Map([["33-b", { status: "correct" as const, hint: "", similarity }]]),
  });
  const state = () => ({ homework: item, submission, checklist: repo.getChecklist(submission)!.checklist });

  for (const [index, similarity] of [79, undefined].entries()) {
    const claimed = repo.claimTextCheck(state(), "rejected-" + index, "{}", [answer], Date.now() + 60_000)!;
    assert.equal(repo.finishTextCheck(claimed, "rejected-" + index, ["33-b"], makeGrading(similarity))?.completed, false);
    const exercise = state().checklist.exercises[0];
    assert.equal(exercise.status, "needs_input");
    assert.equal(exercise.questionCorrection, null);
    assert.equal(exercise.proposedQuestion, answer.question);
  }

  const accepted = repo.claimTextCheck(state(), "accepted", "{}", [answer], Date.now() + 60_000)!;
  assert.equal(repo.finishTextCheck(accepted, "accepted", ["33-b"], makeGrading(80))?.completed, true);
  assert.equal(repo.getChecklist(submission)!.checklist.exercises[0].questionCorrection, answer.question);
});

test("a question without an original reading cannot be confirmed by a similarity score", async () => {
  const { buildPhotoChecklist, editChecklist } = await import("../src/lib/homework-checklist");
  const item = homework("missing-original-question");
  const checklist = editChecklist(buildPhotoChecklist("", null, null), ["33b"], [], true)!;
  repo.commitSubmission({ userId: "kid", homeworkId: item.id, imagePaths: ["/saved.jpg"] }, 0,
    { checklist, expectedChecklistVersion: null, homework: item });
  const submission = repo.getSubmission("kid", item.id)!;
  const state = { homework: item, submission, checklist };
  const answer = { id: "33-b", answer: "4", question: "Kiek yra 2 + 2?", corrected: true };
  const claimed = repo.claimTextCheck(state, "missing", "{}", [answer], Date.now() + 60_000)!;
  const result = { model: "text", results: new Map([["33-b", { status: "correct" as const, hint: "", similarity: 100 }]]) };
  assert.equal(repo.finishTextCheck(claimed, "missing", ["33-b"], result)?.completed, false);
  assert.match(repo.getChecklist(submission)!.checklist.exercises[0].hint, /nuotrauką/);
});
