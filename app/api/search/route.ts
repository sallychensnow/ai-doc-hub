import { querySnowflake } from "@/lib/snowflake"
import { SEARCH_SERVICE } from "@/lib/config"
import { getCallerContext, searchFilterForGroups } from "@/lib/groups"

export const dynamic = "force-dynamic"

/**
 * Cortex Search limited to the caller's groups.
 * SEARCH_PREVIEW cannot run with caller's rights, and the service does not apply the
 * views' row access policy, so the query runs with owner's rights and the group
 * restriction is a filter on the OWNER_ROLE attribute built from the caller's roles.
 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const q = url.searchParams.get("q") || ""
    const limit = Math.min(Number(url.searchParams.get("limit") || 10), 20)

    if (!q.trim()) {
      return Response.json({ results: [], query: "" })
    }

    const ctx = await getCallerContext()
    if (ctx.groups.length === 0) {
      return Response.json({ results: [], query: q, groups: [] })
    }
    const labels = new Map(ctx.groups.map(g => [g.role, g.label]))

    const rows = await querySnowflake(
      `SELECT PARSE_JSON(SNOWFLAKE.CORTEX.SEARCH_PREVIEW('${SEARCH_SERVICE}', ?)) AS result`,
      {
        binds: [JSON.stringify({
          query: q,
          columns: ["CHUNK_TEXT", "FILE_NAME", "PAGE_NUMBER", "CHUNK_ID", "DOCUMENT_ID", "OWNER_ROLE"],
          filter: searchFilterForGroups(ctx.groups),
          limit,
        })],
      },
    )

    const parsed = rows[0]?.RESULT
    const allowed = new Set(ctx.groups.map(g => g.role))
    const results = (parsed?.results || [])
      // Defense in depth: drop anything outside the caller's groups.
      .filter((r: Record<string, unknown>) => allowed.has(String(r.OWNER_ROLE)))
      .map((r: Record<string, unknown>) => ({
        chunkText: r.CHUNK_TEXT,
        fileName: r.FILE_NAME,
        pageNumber: r.PAGE_NUMBER,
        chunkId: r.CHUNK_ID,
        documentId: r.DOCUMENT_ID,
        ownerRole: r.OWNER_ROLE,
        groupLabel: labels.get(String(r.OWNER_ROLE)) ?? r.OWNER_ROLE,
        scores: r["@scores"],
      }))

    return Response.json({ results, query: q, groups: ctx.groups.map(g => g.role) })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Search failed" }, { status: 500 })
  }
}
