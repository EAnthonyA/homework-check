import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { createSubjectTutor, isAiConfigured } from "@/lib/ai";
import { randomUUID } from "node:crypto";
import { consumeTutorRequest, saveTutorExchange } from "@/lib/repo";
import { sanitizeFreeText } from "@/lib/sanitize";
import { parseHelpHistory } from "@/lib/starting-help-history";
import { TUTOR_SUBJECTS, type TutorSubject } from "@/lib/tutor";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "kid") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Netinkami duomenys." }, { status: 400 });
  const data = body as Record<string, unknown>;
  if (typeof data.subject !== "string" || !Object.hasOwn(TUTOR_SUBJECTS, data.subject)) {
    return NextResponse.json({ error: "Pasirink dalyką." }, { status: 400 });
  }
  const question = typeof data.question === "string" ? sanitizeFreeText(data.question, 600) : "";
  if (!question) return NextResponse.json({ error: "Parašyk klausimą." }, { status: 400 });
  if (!isAiConfigured()) return NextResponse.json({ error: "Korepetitorius šiuo metu nepasiekiamas." }, { status: 503 });
  if (!consumeTutorRequest(session.id)) return NextResponse.json({ error: "Kol kas pakanka klausimų. Pabandyk vėliau." }, { status: 429 });

  try {
    const history = parseHelpHistory(JSON.stringify(data.history ?? []));
    const subject = data.subject as TutorSubject;
    const guidance = await createSubjectTutor({ subject: TUTOR_SUBJECTS[subject], question, history });
    const conversationId = typeof data.conversationId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.conversationId)
      ? data.conversationId
      : randomUUID();
    saveTutorExchange({ conversationId, userId: session.id, subject, question, guidance, history });
    return NextResponse.json({ guidance, conversationId });
  } catch {
    return NextResponse.json({ error: "Nepavyko paruošti atsakymo. Bandyk dar kartą." }, { status: 502 });
  }
}
