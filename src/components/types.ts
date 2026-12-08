import type { ExerciseResult } from "@/lib/exercise-progress";
import type { ChecklistView } from "@/lib/homework-checklist";
import type { Role } from "@/lib/repo";

export interface SessionProp {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  role: Role;
}

export interface AssessmentEvidence {
  model: string;
  taskTextVisibility: "clear" | "partial" | "missing" | "unknown";
  handwritingLegibility: "clear" | "mixed" | "unclear" | "unknown";
  checks: Array<{
    part: string;
    verdict: "correct" | "incorrect" | "unverifiable";
    questionRead: string;
    answerRead: string;
    reason: string;
  }>;
  notes: string[];
  rawResponse: string;
}

export interface SubmissionView {
  checklist: ChecklistView | null;
  exercises: ExerciseResult[];
  knownScope: boolean;
  retryEvidence: Array<{ key: string; attempt: number; answer: string; photo: string | null; readings: AssessmentEvidence[] }>;
  userId: string;
  userName: string;
  imagePath: string;
  imagePaths: string[];
  revision: number;
  createdAt: string;
  aiDone: boolean | null;
  aiCorrect: boolean | null;
  aiCanVerifyCorrectness: boolean | null;
  aiNeedsClearerPhoto: boolean;
  aiSummary: string | null;
  aiGoodParts: string[];
  aiNeedsWork: string[];
  aiReadings: Array<{
    part: string;
    questionRead: string;
    answerRead: string;
  }>;
  aiDebug: (AssessmentEvidence & {
    initialAssessmentRejected?: boolean;
    verification?: AssessmentEvidence | null;
    focusedRecheck?: AssessmentEvidence | null;
    verificationRawResponse: string;
  }) | null;
  manualTaskText: string | null;
  aiUsedManualTask: boolean;
  aiManualTaskVerified: boolean;
  aiError: string | null;
  aiEvaluatedAt: string | null;
  learningReason: string | null;
  learningQuestion: string | null;
  learningGuidance: string | null;
}

export interface HomeworkItemView {
  id: string;
  subject: string;
  description: string;
  dueDate: string;
  details: string | null;
  mineDone: boolean;
  helpRequests: Array<{ userId: string; userName: string; part: string; question: string }>;
  submissions: SubmissionView[];
}

export interface TodayResponse {
  date: string;
  items: HomeworkItemView[];
  user: SessionProp;
}

export interface HistoryItemView {
  id: string;
  subject: string;
  description: string;
  dueDate: string;
  doneAt: string;
  doneDate: string;
  doneByName: string | null;
  doneSource: "parent" | "ai" | null;
  submissions: SubmissionView[];
}

export interface HistoryResponse {
  items: HistoryItemView[];
}

export interface AssessmentItemView {
  id: string;
  date: string;
  type: string;
  group: string;
  topic: string;
  enteredDate: string | null;
}

export interface AssessmentsResponse {
  date: string;
  items: AssessmentItemView[];
}

export interface MessageAttachmentView {
  id: string;
  name: string;
  href: string;
}

export interface MessageItemView {
  id: string;
  sender: string;
  subject: string;
  body: string;
  receivedAt: string;
  attachments: MessageAttachmentView[];
}

export interface MessagesResponse {
  items: MessageItemView[];
}
