export type RemarkKind = "praise" | "concern" | "info" | "unknown";
export type RemarkMood = Extract<RemarkKind, "praise" | "concern">;

export interface Remark {
  id: string;
  kind: RemarkKind;
  occurredAt: string;
  subject: string;
  teacher: string;
  body: string;
  read: boolean;
}

export interface RemarksResponse {
  items: Remark[];
  unreadCount: number;
  mood: RemarkMood | null;
  announcement: (Remark & { kind: RemarkMood }) | null;
}
