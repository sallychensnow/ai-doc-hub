import { querySnowflake } from "@/lib/snowflake"
import { refreshStage, removeStageFile, toRelativePath } from "@/lib/stage"
import { CHUNKS_TABLE, DOCS_TABLE, EXTRACTIONS_TABLE } from "@/lib/config"
import { assertInGroup, errorResponse, getVisibleDocument } from "@/lib/groups"

export const dynamic = "force-dynamic"

/**
 * Delete a document of one of the caller's groups.
 * 1. Visibility through the caller's view (404 for missing or other groups' documents).
 * 2. Re-check membership of the document's group.
 * 3. Owner's-rights deletes, scoped by DOCUMENT_ID AND OWNER_ROLE.
 */
export async function DELETE(req: Request) {
  try {
    const url = new URL(req.url)
    const docId = url.searchParams.get("id")
    if (!docId) {
      return Response.json({ error: "Missing id parameter" }, { status: 400 })
    }

    const doc = await getVisibleDocument(docId)
    if (!doc) {
      return Response.json({ error: "Document not found" }, { status: 404 })
    }
    const ownerRole = String(doc.OWNER_ROLE)
    await assertInGroup(ownerRole)

    const binds = [docId, ownerRole]
    const chunkResult = await querySnowflake(
      `DELETE FROM ${CHUNKS_TABLE} WHERE DOCUMENT_ID = ? AND OWNER_ROLE = ?`, { binds },
    )
    await querySnowflake(
      `DELETE FROM ${EXTRACTIONS_TABLE} WHERE DOCUMENT_ID = ? AND OWNER_ROLE = ?`, { binds },
    )
    await querySnowflake(
      `DELETE FROM ${DOCS_TABLE} WHERE DOCUMENT_ID = ? AND OWNER_ROLE = ?`, { binds },
    )

    const stageFilePath = doc.STAGE_FILE_PATH as string | null
    const relPath = stageFilePath ? toRelativePath(stageFilePath) : ""
    let stageFileRemoved = false
    try {
      stageFileRemoved = await removeStageFile(relPath)
    } catch {
      // Stage file may not exist or already removed
    }
    await refreshStage()

    return Response.json({
      documentId: docId,
      ownerRole,
      chunksDeleted: chunkResult[0]?.["number of rows deleted"] ?? 0,
      stageFile: relPath || null,
      stageFileRemoved,
      message: "Document, chunks, extractions, and stage file deleted.",
    })
  } catch (e) {
    return errorResponse(e, "Delete failed")
  }
}
