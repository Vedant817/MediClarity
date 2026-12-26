import { auth } from "@clerk/nextjs/server";
import connectDB from "@/lib/db";
import { tenantRepos } from "@/server/repositories";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!/^[a-f0-9]{24}$/i.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  await connectDB();
  const deleted = await tenantRepos(userId).reminders.findOneAndDelete({ _id: id, userId });
  if (!deleted) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ ok: true });
}
