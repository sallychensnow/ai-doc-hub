import { querySnowflake } from "@/lib/snowflake"
import crypto from "crypto"
import { EXTRACTIONS_TABLE, EXTRACTIONS_VIEW, APP_WAREHOUSE } from "@/lib/config"
import { assertInGroup, errorResponse, getVisibleDocument } from "@/lib/groups"

export const dynamic = "force-dynamic"

/** Saved extraction results visible to the caller (caller's rights, filtered view). */
export async function GET(req: Request) {
  try {
    const docId = new URL(req.url).searchParams.get("documentId")
    const rows = await querySnowflake(
      `SELECT EXTRACTION_ID, DOCUMENT_ID, OWNER_ROLE, FIELDS, RESULT, CREATED_BY, CREATED_AT
         FROM ${EXTRACTIONS_VIEW}
        WHERE (? IS NULL OR DOCUMENT_ID = ?)
        ORDER BY CREATED_AT DESC`,
      { callersRights: true, warehouse: APP_WAREHOUSE, binds: [docId, docId] },
    )
    const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
    return Response.json(rows.map(r => ({
      extractionId: r.EXTRACTION_ID,
      documentId: r.DOCUMENT_ID,
      ownerRole: r.OWNER_ROLE,
      fields: parse(r.FIELDS),
      result: parse(r.RESULT),
      createdBy: r.CREATED_BY,
      createdAt: r.CREATED_AT instanceof Date ? r.CREATED_AT.toISOString() : r.CREATED_AT,
    })))
  } catch (e) {
    return errorResponse(e, "Failed to fetch extractions")
  }
}

/**
 * Save an extraction result for a document. The document must be visible to the caller and
 * the caller must hold its group; the row inherits the document's OWNER_ROLE.
 */
export async function POST(req: Request) {
  try {
    const { documentId, fields, result } = (await req.json()) as {
      documentId: string
      fields: string[]
      result: unknown
    }
    if (!documentId || !fields?.length || result === undefined) {
      return Response.json({ error: "documentId, fields and result are required" }, { status: 400 })
    }
    const doc = await getVisibleDocument(documentId)
    if (!doc) return Response.json({ error: "Document not found" }, { status: 404 })
    const ownerRole = String(doc.OWNER_ROLE)
    const ctx = await assertInGroup(ownerRole)

    const extractionId = `ext_${crypto.randomUUID()}`
    await querySnowflake(
      `INSERT INTO ${EXTRACTIONS_TABLE} (EXTRACTION_ID, DOCUMENT_ID, OWNER_ROLE, FIELDS, RESULT, CREATED_BY)
       SELECT ?, ?, ?, PARSE_JSON(?), PARSE_JSON(?), ?`,
      { binds: [extractionId, documentId, ownerRole, JSON.stringify(fields), JSON.stringify(result), ctx.user] },
    )
    return Response.json({ extractionId, documentId, ownerRole })
  } catch (e) {
    return errorResponse(e, "Failed to save extraction")
  }
}
