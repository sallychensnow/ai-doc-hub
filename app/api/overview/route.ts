import { querySnowflake } from "@/lib/snowflake"
import { CHUNKS_VIEW, DOCS_VIEW, APP_WAREHOUSE } from "@/lib/config"

export const dynamic = "force-dynamic"

/** Counts for the caller's groups only (caller's rights, row-access-filtered views). */
export async function GET() {
  try {
    const [docRows, chunkRows] = await Promise.all([
      querySnowflake(`SELECT COUNT(*) AS cnt, MAX(CREATED_AT) AS latest FROM ${DOCS_VIEW}`, { callersRights: true, warehouse: APP_WAREHOUSE }),
      querySnowflake(`SELECT COUNT(*) AS cnt, COUNT(DISTINCT DOCUMENT_ID) AS doc_cnt FROM ${CHUNKS_VIEW}`, { callersRights: true, warehouse: APP_WAREHOUSE }),
    ])
    return Response.json({
      totalDocuments: Number(docRows[0]?.CNT ?? 0),
      latestUpload: docRows[0]?.LATEST ?? null,
      totalChunks: Number(chunkRows[0]?.CNT ?? 0),
      indexedDocuments: Number(chunkRows[0]?.DOC_CNT ?? 0),
    })
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed to fetch overview" }, { status: 500 })
  }
}
