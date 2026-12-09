import { querySnowflake } from "@/lib/snowflake"
import { CHUNKS_VIEW, DOCS_VIEW, EXTRACTIONS_VIEW, APP_WAREHOUSE } from "@/lib/config"
import { getCallerContext } from "@/lib/groups"

export const dynamic = "force-dynamic"

/**
 * Documents of the caller's groups. Runs with caller's rights against the views, so the
 * row access policy IS_ROLE_IN_SESSION(OWNER_ROLE) filters the rows in Snowflake.
 * Files are downloaded through /api/download, which re-checks visibility.
 */
export async function GET() {
  try {
    const [rows, ctx] = await Promise.all([
      querySnowflake(
        `SELECT d.DOCUMENT_ID, d.FILE_NAME, d.FILE_SIZE, d.TOTAL_PAGES, d.SOURCE, d.CREATED_AT,
                d.OWNER_ROLE, d.UPLOADED_BY, d.STAGE_FILE_PATH,
                (SELECT COUNT(*) FROM ${CHUNKS_VIEW} c WHERE c.DOCUMENT_ID = d.DOCUMENT_ID) AS CHUNK_COUNT,
                (SELECT COUNT(*) FROM ${EXTRACTIONS_VIEW} x WHERE x.DOCUMENT_ID = d.DOCUMENT_ID) AS EXTRACTION_COUNT
           FROM ${DOCS_VIEW} d
          ORDER BY d.CREATED_AT DESC`,
        { callersRights: true, warehouse: APP_WAREHOUSE },
      ),
      getCallerContext(),
    ])

    const labels = new Map(ctx.groups.map(g => [g.role, g.label]))

    function toIso(val: unknown): string | null {
      if (!val) return null
      if (val instanceof Date) return val.toISOString()
      return String(val)
    }

    return Response.json(rows.map((r: Record<string, unknown>) => ({
      documentId: r.DOCUMENT_ID,
      fileName: r.FILE_NAME,
      fileSize: Number(r.FILE_SIZE ?? 0),
      totalPages: Number(r.TOTAL_PAGES ?? 0),
      source: r.SOURCE,
      createdAt: toIso(r.CREATED_AT),
      chunkCount: Number(r.CHUNK_COUNT ?? 0),
      extractionCount: Number(r.EXTRACTION_COUNT ?? 0),
      ownerRole: r.OWNER_ROLE,
      groupLabel: labels.get(String(r.OWNER_ROLE)) ?? r.OWNER_ROLE,
      uploadedBy: r.UPLOADED_BY ?? null,
      downloadUrl: r.STAGE_FILE_PATH ? `/api/download?id=${encodeURIComponent(String(r.DOCUMENT_ID))}` : null,
    })))
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed to fetch documents" }, { status: 500 })
  }
}
