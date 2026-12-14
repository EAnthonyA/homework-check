// Thin typed repository over the SQLite database (plain SQL, no ORM).
// SQL statements are prepared lazily on first use, so importing this module
// never opens the database (important for Next.js build workers).
import { randomUUID } from "node:crypto";
import type { StatementSync } from "node:sqlite";
import { getDb } from "./db";
import { MAX_PHOTOS } from "./upload-rules";
import type { Remark, RemarksResponse } from "./remarks";
import { parseDebug } from "./assessment-evidence";
import { checklistComplete, mergePhotoChecklist, repairPhotoChecklist, type HomeworkChecklist, type TextCheckInput, type TextCheckResult } from "./homework-checklist";
import type { WordMark } from "./coloring-task";
import type { TutorSubject, TutorTurn } from "./tutor";

export type Role = "parent" | "kid";

export function saveTutorExchange(input: {
  conversationId: string;
  userId: string;
  subject: TutorSubject;
  question: string;
  guidance: string;
  history: TutorTurn[];
}): void {
  stmt(`
    INSERT INTO tutor_exchanges (conversation_id, user_id, subject, question, guidance, history_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(input.conversationId, input.userId, input.subject, input.question, input.guidance, JSON.stringify(input.history));
}

type RemarkImport = Omit<Remark, "read">;

export function importRemarks(items: RemarkImport[], today: string): number {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const initialized = stmt("SELECT 1 FROM remark_import WHERE singleton = 1").get();
    const insert = stmt(`
      INSERT INTO remark_items (id, kind, occurred_at, subject, teacher, body, announcement_day)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
    `);
    let added = 0;
    for (const item of items) {
      const announcementDay = initialized && item.occurredAt.startsWith(today) ? today : null;
      added += Number(insert.run(
        item.id, item.kind, item.occurredAt, item.subject, item.teacher, item.body, announcementDay,
      ).changes);
    }
    stmt("INSERT INTO remark_import VALUES (1) ON CONFLICT DO NOTHING").run();
    db.exec("COMMIT");
    return added;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const latestAnnouncingRemarkOfDay = `
  SELECT id FROM remark_items
  WHERE announcement_day = ? AND kind IN ('praise', 'concern')
  ORDER BY occurred_at DESC, id DESC
  LIMIT 1
`;

export function listRemarks(userId: string, today: string, role: Role): RemarksResponse {
  const rows = stmt(`
    SELECT i.id, i.kind, i.occurred_at AS occurredAt, i.subject, i.teacher, i.body,
      r.read_at IS NOT NULL AS is_read, r.announced_at IS NOT NULL AS is_announced
    FROM remark_items i
    LEFT JOIN remark_receipts r ON r.remark_id = i.id AND r.user_id = ?
    ORDER BY i.occurred_at DESC, i.id DESC
  `).all(userId) as unknown as (RemarkImport & { is_read: number; is_announced: number })[];
  const latest = stmt(latestAnnouncingRemarkOfDay).get(today);
  const recent = rows.find((row) => row.id === latest?.id);
  const kind = recent?.kind === "praise" || recent?.kind === "concern" ? recent.kind : null;
  const items = rows.map(({ id, kind, occurredAt, subject, teacher, body, is_read }) => ({
    id, kind, occurredAt, subject, teacher, body, read: Boolean(is_read),
  }));
  const announcement = recent && kind && !recent.is_announced && !recent.is_read
    ? { id: recent.id, kind, occurredAt: recent.occurredAt, subject: recent.subject,
      teacher: recent.teacher, body: recent.body, read: false }
    : null;
  const mood = role === "kid" && kind === "concern" && !announcement ? null : kind;

  return { items, unreadCount: items.filter((item) => !item.read).length, mood, announcement };
}

export function markRemarkRead(userId: string, id: string): boolean {
  const result = stmt(`
    INSERT INTO remark_receipts (user_id, remark_id, read_at)
    SELECT ?, id, CURRENT_TIMESTAMP FROM remark_items WHERE id = ?
    ON CONFLICT(user_id, remark_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)
  `).run(userId, id);
  return result.changes === 1;
}

export function claimRemarkAnnouncement(userId: string, id: string, today: string): boolean {
  const result = stmt(`
    INSERT INTO remark_receipts (user_id, remark_id, announced_at)
    SELECT ?, id, CURRENT_TIMESTAMP FROM remark_items
    WHERE id = ? AND id = (${latestAnnouncingRemarkOfDay})
    ON CONFLICT(user_id, remark_id) DO UPDATE SET announced_at = excluded.announced_at
    WHERE announced_at IS NULL AND read_at IS NULL
  `).run(userId, id, today);
  return result.changes === 1;
}

// An atomic fixed window shared by all homework items for this user.
export function consumeTutorRequest(userId: string, now = Date.now()): boolean {
  const hourAgo = now - 60 * 60 * 1000;
  const result = getDb().prepare(`
    INSERT INTO tutor_usage (user_id, window_started, request_count) VALUES (?, ?, 1)
    ON CONFLICT(user_id) DO UPDATE SET
      window_started = CASE WHEN window_started <= ? THEN excluded.window_started ELSE window_started END,
      request_count = CASE WHEN window_started <= ? THEN 1 ELSE request_count + 1 END
    WHERE window_started <= ? OR request_count < 30
  `).run(userId, now, hourAgo, hourAgo, hourAgo);

  return result.changes === 1;
}

export interface UserRow {
  id: string;
  google_sub: string;
  email: string;
  name: string;
  picture: string | null;
  role: Role;
  created_at: string;
  updated_at: string;
}

export interface HomeworkRow {
  id: string;
  source_id: string;
  subject: string;
  description: string;
  due_date: string;
  details: string | null;
  assigned_date: string | null;
  done_at: string | null;
  done_by: string | null;
  done_source: "parent" | "ai" | null;
  completion_version: number;
  created_at: string;
  updated_at: string;
}

export interface HomeworkHistoryRow extends HomeworkRow {
  done_by_name: string | null;
}

export interface AssessmentRow {
  id: string;
  source_id: string;
  assessment_date: string;
  assessment_type: string;
  group_name: string;
  topic: string;
  entered_date: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  source_id: string;
  sender: string;
  subject: string;
  body: string;
  received_at: string;
  created_at: string;
  updated_at: string;
}

export interface MessageAttachmentRow {
  id: string;
  message_id: string;
  name: string;
  source_path: string;
  created_at: string;
}

export interface SubmissionWithUser {
  id: string;
  user_id: string;
  homework_id: string;
  image_path: string;
  image_paths: string | null;
  revision: number;
  note: string | null;
  ai_done: number | null;
  ai_correct: number | null;
  ai_can_verify_correctness: number | null;
  ai_needs_clearer_photo: number | null;
  ai_summary: string | null;
  ai_good_parts: string | null;
  ai_needs_work: string | null;
  ai_debug: string | null;
  manual_task_text: string | null;
  ai_used_manual_task: number | null;
  ai_error: string | null;
  ai_evaluated_at: string | null;
  learning_reason: string | null;
  learning_question: string | null;
  learning_guidance: string | null;
  created_at: string;
  user_name: string;
  user_role: Role;
}

export interface ScrapeRunRow {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  items_added: number;
  items_changed: number;
  error: string | null;
}

export function newId(): string {
  return randomUUID();
}

const statementCache = new Map<string, StatementSync>();

function stmt(sql: string): StatementSync {
  let s = statementCache.get(sql);
  if (!s) {
    s = getDb().prepare(sql);
    statementCache.set(sql, s);
  }
  return s;
}

// ---------- Users ----------

const UPSERT_USER_SQL = `
  INSERT INTO users (id, google_sub, email, name, picture, role)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(google_sub) DO UPDATE SET
    email = excluded.email,
    name = excluded.name,
    picture = excluded.picture
`;

export function upsertUser(input: {
  googleSub: string;
  email: string;
  name: string;
  picture: string | null;
  role: Role;
}): UserRow {
  stmt(UPSERT_USER_SQL).run(
    newId(),
    input.googleSub,
    input.email,
    input.name,
    input.picture,
    input.role,
  );
  return getUserByGoogleSub(input.googleSub)!;
}

export function getUserByGoogleSub(googleSub: string): UserRow | undefined {
  return stmt("SELECT * FROM users WHERE google_sub = ?").get(googleSub) as UserRow | undefined;
}

export function getUserById(id: string): UserRow | undefined {
  return stmt("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

export function getUserByEmail(email: string): UserRow | undefined {
  return stmt("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
}

export function listUsers(): UserRow[] {
  return stmt("SELECT * FROM users ORDER BY created_at ASC").all() as unknown as UserRow[];
}

export function setUserRole(id: string, role: Role): void {
  stmt(
    "UPDATE users SET role = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
  ).run(role, id);
}

// ---------- Homework ----------

export function getHomeworkBySourceId(sourceId: string): HomeworkRow | undefined {
  return stmt("SELECT * FROM homework_items WHERE source_id = ?").get(sourceId) as HomeworkRow | undefined;
}

const INSERT_HOMEWORK_SQL = `
  INSERT INTO homework_items (id, source_id, subject, description, due_date, details, assigned_date)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`;
const UPDATE_HOMEWORK_SQL = `
  UPDATE homework_items
  SET subject = ?, description = ?, due_date = ?, details = ?, assigned_date = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id = ?
`;

export function upsertHomeworkItem(input: {
  sourceId: string;
  subject: string;
  description: string;
  dueDate: string;
  details?: string | null;
  assignedDate?: string | null;
}): { item: HomeworkRow; created: boolean; changed: boolean } {
  const existing = getHomeworkBySourceId(input.sourceId);
  if (existing) {
    const changed =
      existing.subject !== input.subject ||
      existing.description !== input.description ||
      existing.due_date !== input.dueDate ||
      (existing.details ?? null) !== (input.details ?? null) ||
      (existing.assigned_date ?? null) !== (input.assignedDate ?? null);
    if (changed) {
      stmt(UPDATE_HOMEWORK_SQL).run(
        input.subject,
        input.description,
        input.dueDate,
        input.details ?? null,
        input.assignedDate ?? null,
        existing.id,
      );
      return { item: getHomeworkBySourceId(input.sourceId)!, created: false, changed: true };
    }
    return { item: existing, created: false, changed: false };
  }
  stmt(INSERT_HOMEWORK_SQL).run(
    newId(),
    input.sourceId,
    input.subject,
    input.description,
    input.dueDate,
    input.details ?? null,
    input.assignedDate ?? null,
  );
  return { item: getHomeworkBySourceId(input.sourceId)!, created: true, changed: false };
}

export function getHomeworkById(id: string): HomeworkRow | undefined {
  return stmt("SELECT * FROM homework_items WHERE id = ?").get(id) as HomeworkRow | undefined;
}

export function saveHomeworkHelpRequest(userId: string, homeworkId: string, part: string, question: string): void {
  stmt(`INSERT INTO homework_help_requests (user_id, homework_id, part, question)
    VALUES (?, ?, ?, ?) ON CONFLICT(user_id, homework_id) DO UPDATE SET
    part = excluded.part, question = excluded.question, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .run(userId, homeworkId, part, question);
}

export function deleteHomeworkHelpRequest(userId: string, homeworkId: string): void {
  stmt("DELETE FROM homework_help_requests WHERE user_id = ? AND homework_id = ?").run(userId, homeworkId);
}

export function listHomeworkHelpRequests(homeworkId: string): Array<{ userId: string; userName: string; part: string; question: string }> {
  return stmt(`SELECT r.user_id AS userId, u.name AS userName, r.part, r.question
    FROM homework_help_requests r JOIN users u ON u.id = r.user_id WHERE r.homework_id = ?`).all(homeworkId) as Array<{ userId: string; userName: string; part: string; question: string }>;
}

export function listHomeworkByDate(date: string): HomeworkRow[] {
  return stmt("SELECT * FROM homework_items WHERE due_date = ? ORDER BY subject ASC").all(date) as unknown as HomeworkRow[];
}

export function listHomeworkFrom(date: string): HomeworkRow[] {
  return stmt(
    "SELECT * FROM homework_items WHERE due_date >= ? AND done_at IS NULL ORDER BY due_date ASC, subject ASC",
  ).all(date) as unknown as HomeworkRow[];
}

export function listAllHomework(): HomeworkRow[] {
  return stmt("SELECT * FROM homework_items ORDER BY due_date ASC, subject ASC").all() as unknown as HomeworkRow[];
}

export function listUnfinishedHomework(): HomeworkRow[] {
  return stmt("SELECT * FROM homework_items WHERE done_at IS NULL ORDER BY due_date ASC, subject ASC").all() as unknown as HomeworkRow[];
}

export function markHomeworkDone(id: string, doneBy: string, source: "parent" | "ai" = "parent"): void {
  const result = stmt(
    "UPDATE homework_items SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), done_by = ?, done_source = ?, completion_version = completion_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND done_at IS NULL",
  ).run(doneBy, source, id);
  if (result.changes) {
    recordHomeworkEvent(id, doneBy, source === "ai" ? "ai_completed" : "parent_completed");
  }
}

export function reopenHomework(id: string, userId: string | null = null): void {
  const result = stmt(
    "UPDATE homework_items SET done_at = NULL, done_by = NULL, done_source = NULL, completion_version = completion_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND done_at IS NOT NULL",
  ).run(id);
  if (result.changes) recordHomeworkEvent(id, userId, "reopened");
}

function recordHomeworkEvent(homeworkId: string, userId: string | null, eventType: string, reason: string | null = null, revision: number | null = null, action: string | null = null): void {
  stmt("INSERT INTO homework_events (id, homework_id, user_id, event_type, reason, submission_revision, action) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(newId(), homeworkId, userId, eventType, reason, revision, action);
}

export function homeworkQualityReport(since: string) {
  const summary = stmt(`
    WITH recent_pairs AS (
      SELECT DISTINCT e.homework_id, e.user_id
      FROM homework_events e JOIN users u ON u.id = e.user_id
      WHERE e.event_type = 'check' AND e.created_at >= ? AND u.role = 'kid'
    ), first_checks AS (
      SELECT e.homework_id, e.user_id, MIN(e.rowid) AS first_id
      FROM homework_events e JOIN recent_pairs r ON r.homework_id = e.homework_id AND r.user_id = e.user_id
      WHERE e.event_type = 'check'
      GROUP BY e.homework_id, e.user_id
    )
    SELECT COUNT(*) AS assignments,
      SUM(CASE WHEN first.reason = 'correct' THEN 1 ELSE 0 END) AS first_check_correct,
      SUM(CASE WHEN first.reason <> 'correct' AND EXISTS (
        SELECT 1 FROM homework_events e
        WHERE e.homework_id = first.homework_id AND e.user_id = first.user_id AND e.event_type = 'ai_completed'
          AND e.rowid > first.rowid
          AND NOT EXISTS (SELECT 1 FROM homework_events p WHERE p.homework_id = first.homework_id
            AND p.event_type = 'parent_completed' AND p.rowid > first.rowid AND p.rowid < e.rowid)
      ) THEN 1 ELSE 0 END) AS recovered_by_ai,
      SUM(CASE WHEN h.done_source = 'parent' THEN 1 ELSE 0 END) AS parent_completed,
      SUM(CASE WHEN h.done_at IS NULL THEN 1 ELSE 0 END) AS unresolved
    FROM first_checks f JOIN homework_events first ON first.rowid = f.first_id
    JOIN homework_items h ON h.id = first.homework_id
  `).get(since);
  const reasons = stmt(`SELECT e.reason, COUNT(*) AS count FROM homework_events e
    JOIN users u ON u.id = e.user_id
    WHERE e.event_type = 'check' AND e.created_at >= ? AND u.role = 'kid'
    GROUP BY e.reason ORDER BY count DESC`).all(since);
  const reopenings = stmt(`SELECT COUNT(*) AS count FROM homework_events r
    WHERE r.event_type = 'reopened' AND r.created_at >= ? AND EXISTS (
      SELECT 1 FROM homework_events a WHERE a.homework_id = r.homework_id AND a.event_type = 'ai_completed'
        AND a.rowid = (SELECT MAX(p.rowid) FROM homework_events p WHERE p.homework_id = r.homework_id
          AND p.rowid < r.rowid AND p.event_type IN ('ai_completed', 'parent_completed'))
    )`).get(since);
  const repeatedEvidenceRequests = stmt(`
    SELECT COUNT(*) AS count FROM (
      SELECT e.homework_id, e.user_id FROM homework_events e JOIN users u ON u.id = e.user_id
      WHERE e.event_type = 'check' AND e.action = 'add_evidence_or_retry' AND e.created_at >= ? AND u.role = 'kid'
      GROUP BY e.homework_id, e.user_id HAVING COUNT(*) > 1
    )
  `).get(since);
  const focusedRetries = stmt(`SELECT COUNT(*) AS attempts,
    COUNT(CASE WHEN r.status IN ('correct', 'incorrect') THEN 1 END) AS resolved
    FROM exercise_retries r JOIN submissions s ON s.id = r.submission_id JOIN users u ON u.id = s.user_id
    WHERE u.role = 'kid' AND r.started_at >= ?`).get(since);
  const worksheetResubmissions = stmt(`SELECT COUNT(*) AS count FROM homework_events e JOIN users u ON u.id = e.user_id
    WHERE u.role = 'kid' AND e.event_type = 'worksheet_resubmitted' AND e.created_at >= ?`).get(since);
  return { since, summary, reasons, reopenings, repeatedEvidenceRequests, focusedRetries, worksheetResubmissions };
}

export function listHomeworkHistory(userId?: string): HomeworkHistoryRow[] {
  return stmt(`
    SELECT h.*, u.name AS done_by_name
    FROM homework_items h
    LEFT JOIN users u ON u.id = h.done_by
    WHERE h.done_at IS NOT NULL AND (? IS NULL OR EXISTS (
      SELECT 1 FROM submissions s WHERE s.homework_id = h.id AND s.user_id = ?
    ))
    ORDER BY h.done_at DESC, h.due_date DESC
  `).all(userId ?? null, userId ?? null) as unknown as HomeworkHistoryRow[];
}

// ---------- Assessments ----------

export function getAssessmentById(id: string): AssessmentRow | undefined {
  return stmt("SELECT * FROM assessment_items WHERE id = ?").get(id) as AssessmentRow | undefined;
}

export function getAssessmentBySourceId(sourceId: string): AssessmentRow | undefined {
  return stmt("SELECT * FROM assessment_items WHERE source_id = ?").get(sourceId) as AssessmentRow | undefined;
}

const INSERT_ASSESSMENT_SQL = `
  INSERT INTO assessment_items (
    id, source_id, assessment_date, assessment_type, group_name, topic, entered_date, active
  ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
`;
const UPDATE_ASSESSMENT_SQL = `
  UPDATE assessment_items
  SET assessment_date = ?, assessment_type = ?, group_name = ?, topic = ?, entered_date = ?, active = 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id = ?
`;

export function upsertAssessmentItem(input: {
  sourceId: string;
  assessmentDate: string;
  assessmentType: string;
  groupName: string;
  topic: string;
  enteredDate?: string | null;
}): { item: AssessmentRow; created: boolean; changed: boolean } {
  const existing = getAssessmentBySourceId(input.sourceId);
  if (existing) {
    const changed =
      existing.assessment_date !== input.assessmentDate ||
      existing.assessment_type !== input.assessmentType ||
      existing.group_name !== input.groupName ||
      existing.topic !== input.topic ||
      (existing.entered_date ?? null) !== (input.enteredDate ?? null) ||
      existing.active !== 1;
    if (changed) {
      stmt(UPDATE_ASSESSMENT_SQL).run(
        input.assessmentDate,
        input.assessmentType,
        input.groupName,
        input.topic,
        input.enteredDate ?? null,
        existing.id,
      );
      return { item: getAssessmentBySourceId(input.sourceId)!, created: false, changed: true };
    }
    return { item: existing, created: false, changed: false };
  }
  stmt(INSERT_ASSESSMENT_SQL).run(
    newId(),
    input.sourceId,
    input.assessmentDate,
    input.assessmentType,
    input.groupName,
    input.topic,
    input.enteredDate ?? null,
  );
  return { item: getAssessmentBySourceId(input.sourceId)!, created: true, changed: false };
}

// The source does not expose a stable assessment ID. A full successful scrape
// therefore reconciles its visible schedule: missing rows are retired, while a
// rescheduled row is imported as the new date.
export function deactivateAssessments(): void {
  stmt(
    "UPDATE assessment_items SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE active = 1",
  ).run();
}

export function listUpcomingAssessments(date: string): AssessmentRow[] {
  return stmt(
    "SELECT * FROM assessment_items WHERE active = 1 AND assessment_date >= ? ORDER BY assessment_date ASC, group_name ASC",
  ).all(date) as unknown as AssessmentRow[];
}

// ---------- Messages ----------

export function getMessageBySourceId(sourceId: string): MessageRow | undefined {
  return stmt("SELECT * FROM message_items WHERE source_id = ?").get(sourceId) as MessageRow | undefined;
}

export function getMessageById(id: string): MessageRow | undefined {
  return stmt("SELECT * FROM message_items WHERE id = ?").get(id) as MessageRow | undefined;
}

export function listMessages(): MessageRow[] {
  return stmt("SELECT * FROM message_items ORDER BY received_at DESC, created_at DESC").all() as unknown as MessageRow[];
}

export function listUnreadMessages(userId: string): MessageRow[] {
  return stmt(`
    SELECT m.*
    FROM message_items m
    LEFT JOIN message_reads r ON r.message_id = m.id AND r.user_id = ?
    WHERE r.message_id IS NULL
    ORDER BY m.received_at DESC, m.created_at DESC
  `).all(userId) as unknown as MessageRow[];
}

export function markMessageRead(userId: string, messageId: string): void {
  stmt("INSERT INTO message_reads (user_id, message_id) VALUES (?, ?) ON CONFLICT(user_id, message_id) DO NOTHING")
    .run(userId, messageId);
}

export function listMessageAttachments(messageId: string): MessageAttachmentRow[] {
  return stmt("SELECT * FROM message_attachments WHERE message_id = ? ORDER BY created_at ASC, name ASC").all(messageId) as unknown as MessageAttachmentRow[];
}

export function getMessageAttachment(messageId: string, attachmentId: string): MessageAttachmentRow | undefined {
  return stmt("SELECT * FROM message_attachments WHERE message_id = ? AND id = ?").get(messageId, attachmentId) as MessageAttachmentRow | undefined;
}

const INSERT_MESSAGE_SQL = `
  INSERT INTO message_items (id, source_id, sender, subject, body, received_at)
  VALUES (?, ?, ?, ?, ?, ?)
`;
const UPDATE_MESSAGE_SQL = `
  UPDATE message_items
  SET sender = ?, subject = ?, body = ?, received_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id = ?
`;
const UPSERT_MESSAGE_ATTACHMENT_SQL = `
  INSERT INTO message_attachments (id, message_id, name, source_path)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(message_id, source_path) DO UPDATE SET name = excluded.name
`;

export function upsertMessageItem(input: {
  sourceId: string;
  sender: string;
  subject: string;
  body: string;
  receivedAt: string;
  attachments: Array<{ name: string; sourcePath: string }>;
}): { item: MessageRow; created: boolean; changed: boolean } {
  const existing = getMessageBySourceId(input.sourceId);
  let item: MessageRow;
  let created = false;
  let changed = false;
  if (existing) {
    changed = existing.sender !== input.sender || existing.subject !== input.subject ||
      existing.body !== input.body || existing.received_at !== input.receivedAt;
    if (changed) {
      stmt(UPDATE_MESSAGE_SQL).run(input.sender, input.subject, input.body, input.receivedAt, existing.id);
    }
    item = getMessageBySourceId(input.sourceId)!;
  } else {
    stmt(INSERT_MESSAGE_SQL).run(newId(), input.sourceId, input.sender, input.subject, input.body, input.receivedAt);
    item = getMessageBySourceId(input.sourceId)!;
    created = true;
  }
  for (const attachment of input.attachments) {
    stmt(UPSERT_MESSAGE_ATTACHMENT_SQL).run(newId(), item.id, attachment.name, attachment.sourcePath);
  }
  return { item, created, changed };
}

// ---------- Submissions ----------

const UPSERT_SUBMISSION_SQL = `
  INSERT INTO submissions (
    id, user_id, homework_id, image_path, image_paths, note,
    ai_done, ai_correct, ai_can_verify_correctness, ai_needs_clearer_photo, ai_summary, ai_good_parts, ai_needs_work, ai_debug, manual_task_text, ai_used_manual_task, ai_error, ai_evaluated_at,
    learning_reason, learning_question, learning_guidance
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(user_id, homework_id) DO UPDATE SET
    image_path = excluded.image_path,
    image_paths = excluded.image_paths,
    revision = submissions.revision + 1,
    note = excluded.note,
    ai_done = excluded.ai_done,
    ai_correct = excluded.ai_correct,
    ai_can_verify_correctness = excluded.ai_can_verify_correctness,
    ai_needs_clearer_photo = excluded.ai_needs_clearer_photo,
    ai_summary = excluded.ai_summary,
    ai_good_parts = excluded.ai_good_parts,
    ai_needs_work = excluded.ai_needs_work,
    ai_debug = excluded.ai_debug,
    manual_task_text = excluded.manual_task_text,
    ai_used_manual_task = excluded.ai_used_manual_task,
    ai_error = excluded.ai_error,
    ai_evaluated_at = excluded.ai_evaluated_at,
    learning_reason = NULL,
    learning_question = NULL,
    learning_guidance = NULL,
    created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
`;
export function upsertSubmission(input: {
  userId: string;
  homeworkId: string;
  imagePaths: string[];
  note?: string | null;
  aiDone?: boolean | null;
  aiCorrect?: boolean | null;
  aiCanVerifyCorrectness?: boolean | null;
  aiNeedsClearerPhoto?: boolean | null;
  aiSummary?: string | null;
  aiGoodParts?: string[];
  aiNeedsWork?: string[];
  aiDebug?: string | null;
  manualTaskText?: string | null;
  aiUsedManualTask?: boolean | null;
  expectedSubmissionImagePaths?: string[];
  expectedRevision?: number | null;
  manualTaskVerified?: boolean;
  aiError?: string | null;
  aiEvaluatedAt?: string | null;
}): void {
  if (input.imagePaths.length < 1 || input.imagePaths.length > MAX_PHOTOS) {
    throw new Error(`Expected 1–${MAX_PHOTOS} photos`);
  }
  stmt(UPSERT_SUBMISSION_SQL).run(
    newId(),
    input.userId,
    input.homeworkId,
    input.imagePaths[0],
    JSON.stringify(input.imagePaths),
    input.note ?? null,
    input.aiDone == null ? null : input.aiDone ? 1 : 0,
    input.aiCorrect == null ? null : input.aiCorrect ? 1 : 0,
    input.aiCanVerifyCorrectness == null ? null : input.aiCanVerifyCorrectness ? 1 : 0,
    input.aiNeedsClearerPhoto == null ? null : input.aiNeedsClearerPhoto ? 1 : 0,
    input.aiSummary ?? null,
    input.aiGoodParts ? JSON.stringify(input.aiGoodParts) : null,
    input.aiNeedsWork ? JSON.stringify(input.aiNeedsWork) : null,
    input.aiDebug ?? null,
    input.manualTaskText ?? null,
    input.aiUsedManualTask == null ? null : input.aiUsedManualTask ? 1 : 0,
    input.aiError ?? null,
    input.aiEvaluatedAt ?? null,
    null,
    null,
    null,
  );
}

export function saveLearningGuidance(input: {
  userId: string;
  homeworkId: string;
  reason: "careless" | "did-not-understand" | "other";
  question: string;
  guidance: string;
}): void {
  stmt(`
    UPDATE submissions
    SET learning_reason = ?, learning_question = ?, learning_guidance = ?
    WHERE user_id = ? AND homework_id = ?
  `).run(input.reason, input.question, input.guidance, input.userId, input.homeworkId);
}

function submissionIsCurrent(input: Parameters<typeof upsertSubmission>[0]): boolean {
  const current = getSubmission(input.userId, input.homeworkId);
  if (input.expectedRevision !== undefined && (current?.revision ?? null) !== input.expectedRevision) return false;
  if (input.aiUsedManualTask && current && getChecklist(current)) return false;
  if (!input.expectedSubmissionImagePaths) return true;
  const currentPaths = current?.image_paths ?? (current ? JSON.stringify([current.image_path]) : null);
  return Boolean(current && currentPaths === JSON.stringify(input.expectedSubmissionImagePaths));
}

function recordSubmissionCheck(input: Parameters<typeof upsertSubmission>[0], revision: number): void {
  let reason = "uncertain";
  if (input.aiError) reason = "error";
  else if (input.aiDone === false) reason = "incomplete";
  else if (input.aiUsedManualTask && !input.manualTaskVerified && input.aiCorrect === true) reason = "manual_review";
  else if (input.aiCorrect === true) reason = "correct";
  else if (input.aiCorrect === false) reason = "incorrect";
  else if (input.aiCanVerifyCorrectness === false) reason = "missing_evidence";

  const action = reason === "correct" ? "complete" : reason === "incorrect" ? "fix_and_retry"
    : reason === "error" ? "retry" : "add_evidence_or_retry";
  recordHomeworkEvent(input.homeworkId, input.userId, "check", reason, revision, action);
}

function replacementChecklist(
  input: Parameters<typeof upsertSubmission>[0],
  photoChecklist: HomeworkChecklist | null | undefined,
  homework: HomeworkRow,
) {
  const previousSubmission = getSubmission(input.userId, input.homeworkId);
  const previous = previousSubmission && getChecklist(previousSubmission);
  if (!previous || previous.assignment !== assignmentText(homework)) return photoChecklist;
  const schoolText = [homework.description, homework.details].join("\n");
  return photoChecklist ? mergePhotoChecklist(previous.checklist, photoChecklist, schoolText) : previous.checklist;
}

// Commit the evidence and its completion decision together, only if no parent
// changed the status while evaluation was in flight (including done → undone).
export function commitSubmission(
  input: Parameters<typeof upsertSubmission>[0],
  expectedVersion: number,
  photoChecklist?: { checklist: HomeworkChecklist | null; expectedChecklistVersion: number | null; homework: HomeworkRow },
): boolean {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const item = getHomeworkById(input.homeworkId);
    if (!item || item.done_at || item.completion_version !== expectedVersion) {
      db.exec("ROLLBACK");
      return false;
    }
    if (!submissionIsCurrent(input) || (photoChecklist && !photoSelectionIsCurrent(input, item, photoChecklist))) {
      db.exec("ROLLBACK");
      return false;
    }
    const photoResult = photoChecklist && replacementChecklist(input, photoChecklist.checklist, item);
    const { submissionInput, complete } = submissionOutcome(input, photoResult);
    upsertSubmission(submissionInput);
    const submission = getSubmission(input.userId, input.homeworkId)!;
    const { revision } = submission;
    if (photoResult) saveChecklist(submission, item, photoResult);
    recordSubmissionCheck(submissionInput, revision);
    if (revision > 1 && !input.aiUsedManualTask) {
      recordHomeworkEvent(input.homeworkId, input.userId, "worksheet_resubmitted", null, revision);
    }
    // A photographed solution is complete only when AI can confirm both that
    // the whole task is present and that it is correct. A partial or incorrect
    // solution remains active so the child can read the feedback and retry.
    if (complete) {
      markHomeworkDone(input.homeworkId, input.userId, "ai");
    }
    db.exec("COMMIT");
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function submissionOutcome(input: Parameters<typeof upsertSubmission>[0], checklist: HomeworkChecklist | null | undefined) {
  if (!checklist) {
    const complete = Boolean(input.aiDone && input.aiCorrect === true && (!input.aiUsedManualTask || input.manualTaskVerified));
    return { submissionInput: input, complete };
  }

  if (!checklistComplete(checklist)) return { submissionInput: input, complete: false };

  return {
    complete: true,
    submissionInput: {
      ...input,
      aiDone: true,
      aiCorrect: true,
      aiCanVerifyCorrectness: true,
      aiNeedsClearerPhoto: false,
      aiSummary: "Visos užduoties dalys patikrintos.",
      aiGoodParts: checklist.exercises.map(exercise => exercise.name),
      aiNeedsWork: [],
      aiError: null,
    },
  };
}

function photoSelectionIsCurrent(
  input: Parameters<typeof upsertSubmission>[0],
  homework: HomeworkRow,
  selection: { homework: HomeworkRow; expectedChecklistVersion: number | null },
) {
  const previous = getSubmission(input.userId, input.homeworkId);
  const current = previous && getChecklist(previous);

  return assignmentText(homework) === assignmentText(selection.homework)
    && (current?.checklist.version ?? null) === selection.expectedChecklistVersion;
}

export function getSubmission(userId: string, homeworkId: string): SubmissionWithUser | undefined {
  const row = stmt("SELECT * FROM submissions WHERE user_id = ? AND homework_id = ?").get(userId, homeworkId) as
    | (Omit<SubmissionWithUser, "user_name" | "user_role"> & { user_name?: string; user_role?: Role })
    | undefined;
  if (!row) return undefined;
  return { ...row, user_name: row.user_name ?? "", user_role: row.user_role ?? "kid" };
}

export function listSubmissionsForHomework(homeworkId: string): SubmissionWithUser[] {
  return stmt(`
  SELECT s.*, u.name AS user_name, u.role AS user_role
  FROM submissions s
  JOIN users u ON u.id = s.user_id
  WHERE s.homework_id = ?
  ORDER BY s.created_at ASC
`).all(homeworkId) as unknown as SubmissionWithUser[];
}

// ---------- Scrape runs ----------

export function createScrapeRun(): string {
  const id = newId();
  stmt("INSERT INTO scrape_runs (id) VALUES (?)").run(id);
  return id;
}

const FINISH_SCRAPE_RUN_SQL = `
  UPDATE scrape_runs
  SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), status = ?, items_added = ?, items_changed = ?, error = ?
  WHERE id = ?
`;
export function finishScrapeRun(
  id: string,
  result: { status: "success" | "error"; itemsAdded: number; itemsChanged: number; error?: string | null },
): void {
  stmt(FINISH_SCRAPE_RUN_SQL).run(result.status, result.itemsAdded, result.itemsChanged, result.error ?? null, id);
}

export function getLatestScrapeRun(): ScrapeRunRow | undefined {
  return stmt("SELECT * FROM scrape_runs ORDER BY started_at DESC LIMIT 1").get() as ScrapeRunRow | undefined;
}

export interface RetryIdentity {
  submissionId: string;
  revision: number;
  key: string;
  attempt: number;
}

export interface RetryRecord {
  exercise_key: string;
  attempt: number;
  deadline: number;
  status: "pending" | "inconclusive" | "correct" | "incorrect";
  hint: string;
  answer: string;
  photo: string | null;
  evidence: string | null;
}

export function listExerciseRetries(submissionId: string, revision: number): RetryRecord[] {
  return stmt(`SELECT * FROM exercise_retries WHERE submission_id = ? AND revision = ?
    ORDER BY attempt`).all(submissionId, revision) as unknown as RetryRecord[];
}

export function claimExerciseRetry(id: RetryIdentity, deadline: number, answer: string, version: number) {
  return stmt(`INSERT INTO exercise_retries (submission_id, revision, exercise_key, attempt, deadline, answer)
    SELECT s.id, s.revision, ?, ?, ?, ? FROM submissions s JOIN homework_items h ON h.id = s.homework_id
    WHERE s.id = ? AND s.revision = ? AND h.done_at IS NULL AND h.completion_version = ?
    AND NOT EXISTS (SELECT 1 FROM homework_checklists c WHERE c.submission_id = s.id AND c.revision = s.revision)
    ON CONFLICT DO NOTHING`).run(id.key, id.attempt, deadline, answer, id.submissionId, id.revision, version).changes === 1;
}

// Persist the attempt and any assignment completion under the same revision/version guard.
export function finishExerciseRetry(id: RetryIdentity, version: number, outcome: {
  status: RetryRecord["status"]; hint: string; evidence: string | null; photo: string | null;
}, coversAssignment: boolean) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = stmt(`SELECT s.user_id, s.homework_id FROM submissions s JOIN homework_items h ON h.id = s.homework_id
      WHERE s.id = ? AND s.revision = ? AND h.done_at IS NULL AND h.completion_version = ?
      AND NOT EXISTS (SELECT 1 FROM homework_checklists c WHERE c.submission_id = s.id AND c.revision = s.revision)`)
      .get(id.submissionId, id.revision, version);
    if (!current) {
      db.exec("ROLLBACK");
      return false;
    }
    const result = stmt(`UPDATE exercise_retries SET status = CASE WHEN deadline <= ? THEN 'inconclusive' ELSE ? END,
      hint = ?, evidence = ?, photo = ? WHERE submission_id = ? AND revision = ? AND exercise_key = ? AND attempt = ?
      AND status = 'pending' RETURNING status`).get(Date.now(), outcome.status, outcome.hint, outcome.evidence, outcome.photo,
      id.submissionId, id.revision, id.key, id.attempt);
    if (result?.status === "correct" && coversAssignment) {
      stmt(`UPDATE submissions SET ai_done = 1, ai_correct = 1, ai_can_verify_correctness = 1, ai_needs_clearer_photo = 0,
        ai_summary = 'Visos užduoties dalys patikrintos.', ai_needs_work = '[]' WHERE id = ?`).run(id.submissionId);
      markHomeworkDone(String(current.homework_id), String(current.user_id), "ai");
    }
    db.exec("COMMIT");
    return Boolean(result);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

type ChecklistSubmission = Pick<SubmissionWithUser, "id" | "revision">;

export function assignmentText(homework: HomeworkRow) {
  return JSON.stringify([homework.subject, homework.description, homework.details]);
}

export function getChecklist(submission: ChecklistSubmission & Pick<SubmissionWithUser, "ai_debug">) {
  const row = stmt("SELECT assignment, checklist FROM homework_checklists WHERE submission_id = ? AND revision = ?")
    .get(submission.id, submission.revision) as { assignment: string; checklist: string } | undefined;

  if (!row) return null;

  const checklist = JSON.parse(row.checklist) as HomeworkChecklist;
  if (checklist.numberedLayout || checklist.version !== 0 || checklist.scope !== "unconfirmed") {
    return { assignment: row.assignment, checklist };
  }

  const debug = parseDebug(submission.ai_debug);
  const [, description, details] = JSON.parse(row.assignment) as [string, string, string | null];
  return {
    assignment: row.assignment,
    checklist: repairPhotoChecklist(checklist, [description, details].join("\n"), debug, debug?.verification),
  };
}

function saveChecklist(submission: ChecklistSubmission, homework: HomeworkRow, checklist: HomeworkChecklist) {
  stmt(`INSERT INTO homework_checklists (submission_id, revision, assignment, checklist)
    VALUES (?, ?, ?, ?) ON CONFLICT(submission_id, revision) DO UPDATE SET checklist = excluded.checklist`)
    .run(submission.id, submission.revision, assignmentText(homework), JSON.stringify(checklist));
}

export interface ChecklistMutation {
  submission: SubmissionWithUser;
  homework: HomeworkRow;
  checklist: HomeworkChecklist;
}

function currentChecklistMutation(state: ChecklistMutation) {
  const { submission, homework, checklist } = state;
  const item = getHomeworkById(homework.id);
  if (!item || item.done_at || item.completion_version !== homework.completion_version) return false;
  if (assignmentText(item) !== assignmentText(homework)) return false;
  if (getSubmission(submission.user_id, homework.id)?.revision !== submission.revision) return false;

  const stored = getChecklist(submission);
  return stored ? stored.assignment === assignmentText(item) && stored.checklist.version === checklist.version
    : checklist.version === 0;
}

function checklistTransaction<T>(work: () => T): T {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function updateChecklist(state: ChecklistMutation, next: HomeworkChecklist) {
  const { submission, homework, checklist } = state;
  saveChecklist(submission, homework, { ...next, version: checklist.version + 1 });

  if (!checklistComplete(next)) return false;

  stmt(`UPDATE submissions SET ai_done = 1, ai_correct = 1, ai_can_verify_correctness = 1,
    ai_needs_clearer_photo = 0, ai_summary = 'Visos užduoties dalys patikrintos.',
    ai_needs_work = '[]', ai_error = NULL WHERE id = ?`).run(submission.id);
  markHomeworkDone(homework.id, submission.user_id, "ai");
  return true;
}

export function commitChecklistEdit(state: ChecklistMutation, next: HomeworkChecklist) {
  return checklistTransaction(() => currentChecklistMutation(state) ? { completed: updateChecklist(state, next) } : null);
}

export function decideChecklistRemoval(state: ChecklistMutation, exerciseId: string, approve: boolean) {
  return checklistTransaction(() => {
    if (!currentChecklistMutation(state)) return null;
    const exercise = state.checklist.exercises.find(item => item.id === exerciseId);
    if (!exercise?.removalRequested) return null;

    const exercises = approve
      ? state.checklist.exercises.filter(item => item.id !== exerciseId)
      : state.checklist.exercises.map(item => item.id === exerciseId ? { ...item, removalRequested: false } : item);
    return { completed: updateChecklist(state, { ...state.checklist, exercises }) };
  });
}

interface TextCheckRow {
  request: string;
  outcome: string | null;
  deadline: number;
  checklist_version: number;
  completion_version: number;
}

export function getTextCheck(submission: ChecklistSubmission, requestId: string): TextCheckRow | undefined {
  return stmt("SELECT * FROM homework_text_checks WHERE submission_id = ? AND revision = ? AND request_id = ?")
    .get(submission.id, submission.revision, requestId) as TextCheckRow | undefined;
}

export function currentTextCheck(submission: ChecklistSubmission, version: number) {
  return stmt(`SELECT * FROM homework_text_checks WHERE submission_id = ? AND revision = ?
    AND checklist_version = ? AND outcome IS NULL`).get(submission.id, submission.revision, version) as TextCheckRow | undefined;
}

export interface TypedAnswer extends TextCheckInput {
  corrected: boolean;
  marks?: WordMark[];
}

export function claimTextCheck(state: ChecklistMutation, requestId: string, request: string, inputs: TypedAnswer[], deadline: number) {
  return checklistTransaction(() => {
    if (!currentChecklistMutation(state)) return null;

    const { submission, homework, checklist } = state;
    const pending = currentTextCheck(submission, checklist.version);
    if (pending && pending.completion_version === homework.completion_version && pending.deadline > Date.now()) return null;

    const byId = new Map(inputs.map(input => [input.id, input]));
    const exercises = checklist.exercises.map(exercise => {
      const input = byId.get(exercise.id);
      if (!input) return exercise;

      return {
        ...exercise,
        answer: input.answer,
        blankAnswers: input.blankAnswers,
        coloring: exercise.coloring && input.marks ? { ...exercise.coloring, marks: input.marks } : exercise.coloring,
        proposedQuestion: input.corrected ? input.question : undefined,
        status: "error" as const,
        checkedBy: null,
        hint: "",
      };
    });
    const version = checklist.version + 1;
    const next = { ...checklist, version, exercises };
    saveChecklist(submission, homework, next);
    stmt(`INSERT INTO homework_text_checks (
      submission_id, revision, request_id, checklist_version, completion_version, deadline, request
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(submission.id, submission.revision, requestId, version, homework.completion_version, deadline, request);

    return { ...state, checklist: next };
  });
}

export function finishTextCheck(
  state: ChecklistMutation,
  requestId: string,
  ids: string[],
  grading: { model: string; results: Map<string, TextCheckResult> } | null,
) {
  return checklistTransaction(() => {
    if (!currentChecklistMutation(state)) return null;

    const { submission, checklist } = state;
    const claimed = getTextCheck(submission, requestId);
    if (!claimed || claimed.outcome !== null || claimed.checklist_version !== checklist.version) return null;

    const results = claimed.deadline > Date.now() ? grading?.results : undefined;
    const exercises = checklist.exercises.map(exercise => {
      if (!ids.includes(exercise.id)) return exercise;

      const result = results?.get(exercise.id);
      if (!result) return exercise;
      if (exercise.proposedQuestion && (!exercise.question || result.similarity === undefined || result.similarity < 80)) {
        return { ...exercise, status: "needs_input" as const, checkedBy: null,
          hint: exercise.question
            ? "Patikslinta sąlyga per daug skiriasi nuo perskaitytos. Patikrink sąlygą ir bandyk dar kartą."
            : "AI neperskaitė pradinės sąlygos. Pateik aiškesnę užduoties nuotrauką." };
      }

      return { ...exercise, status: result.status, hint: result.hint, checkedBy: "text" as const,
        questionCorrection: exercise.proposedQuestion ?? exercise.questionCorrection, proposedQuestion: undefined };
    });
    const completed = updateChecklist(state, { ...checklist, exercises });
    const parts = exercises.filter(exercise => ids.includes(exercise.id))
      .map(({ id, name, status, hint }) => ({ id, name, status, hint }));

    stmt(`UPDATE homework_text_checks SET outcome = ? WHERE submission_id = ? AND revision = ? AND request_id = ?`)
      .run(JSON.stringify({ completed, parts, model: grading?.model ?? null, results: [...(results ?? [])] }),
        submission.id, submission.revision, requestId);

    return { completed, parts };
  });
}
