export const TUTOR_SUBJECTS = {
  english: "Anglų kalba",
  math: "Matematika",
  lithuanian: "Lietuvių kalba",
  science: "Gamtos mokslai",
  history: "Istorija",
} as const;

export type TutorSubject = keyof typeof TUTOR_SUBJECTS;
export type TutorTurn = { question: string; guidance: string };
