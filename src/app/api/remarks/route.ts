import { getSession } from "@/lib/auth";
import { listRemarks } from "@/lib/repo";
import { vilniusDateString } from "@/lib/timezone";

export async function GET() {
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });

  return Response.json(listRemarks(session.id, vilniusDateString(), session.role), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
