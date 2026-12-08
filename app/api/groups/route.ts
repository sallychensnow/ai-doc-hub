import { getCallerContext } from "@/lib/groups"

export const dynamic = "force-dynamic"

/** The calling user and the groups (roles) they can share documents with. */
export async function GET() {
  try {
    const ctx = await getCallerContext()
    return Response.json(ctx)
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed to load groups" }, { status: 500 })
  }
}
