import { buildContext } from "../../../../../lib/context.mts";

// GET /api/investors/:id/context — 투자자가 인지하는 정보 전체 (JSON, 사람·AI 공용)
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = buildContext(Number(id));
  if (!ctx) return Response.json({ error: `투자자 #${id} 없음` }, { status: 404 });
  return Response.json(ctx, { headers: { "cache-control": "no-store" } });
}
