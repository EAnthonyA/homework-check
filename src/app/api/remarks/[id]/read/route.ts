import { getSession } from "@/lib/auth";
import { markRemarkRead } from "@/lib/repo";

export async function POST(_request: Request, context: RouteContext<"/api/remarks/[id]/read">) {
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await context.params;
  if (!markRemarkRead(session.id, id)) return Response.json({ error: "not found" }, { status: 404 });

  return Response.json({ ok: true });
}
