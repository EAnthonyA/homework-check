import { getSession } from "@/lib/auth";
import { claimRemarkAnnouncement } from "@/lib/repo";
import { vilniusDateString } from "@/lib/timezone";

export async function POST(_request: Request, context: RouteContext<"/api/remarks/[id]/announce">) {
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await context.params;
  return Response.json({ claimed: claimRemarkAnnouncement(session.id, id, vilniusDateString()) });
}
