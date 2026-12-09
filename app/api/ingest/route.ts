import { querySnowflake } from "@/lib/snowflake"
import crypto from "crypto"
import { CHUNKS_TABLE, DOCS_TABLE } from "@/lib/config"
import { assertInGroup, errorResponse } from "@/lib/groups"
import { STAGE, isGroupStageFile } from "@/lib/stage"

export const dynamic = "force-dynamic"

const CHUNK_SIZE = 1000
const CHUNK_OVERLAP = 100

function chunkText(text: string): string[] {
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = start + CHUNK_SIZE
    if (end < text.length) {
      // Try to break at paragraph or sentence boundary
      const slice = text.slice(start, end + 200)
      const paraBreak = slice.lastIndexOf("\n\n", CHUNK_SIZE)
      const sentBreak = slice.lastIndexOf("。", CHUNK_SIZE)
      const dotBreak = slice.lastIndexOf(". ", CHUNK_SIZE)
      const best = Math.max(paraBreak, sentBreak, dotBreak)
      if (best > CHUNK_SIZE * 0.5) {
        end = start + best + 1
      }
    } else {
      end = text.length
    }
    chunks.push(text.slice(start, end).trim())
    start = end - CHUNK_OVERLAP
    if (start < 0) start = 0
    if (end >= text.length) break
  }
  return chunks.filter(c => c.length > 0)
}

export async function POST(req: Request) {
  try {
    const body = await req.json()
    const { fileName, fileSize, content, stageFile, ownerRole } = body as {
      fileName: string
      fileSize: number
      content: string
      stageFile?: string
      ownerRole: string
    }

    if (!fileName || !content) {
      return Response.json({ error: "fileName and content are required" }, { status: 400 })
    }

    // The caller must hold the target group role (checked with caller's rights).
    const ctx = await assertInGroup(ownerRole)

    // A saved document may only point at a file in that group's stage folder.
    if (stageFile && !isGroupStageFile(stageFile, ownerRole)) {
      return Response.json({ error: "stageFile is not in the group's upload folder" }, { status: 400 })
    }

    // Content hash stays per file; the id is per group so each group keeps its own copy.
    const fileHash = crypto.createHash("md5").update(content).digest("hex")
    const docId = `doc_${crypto.createHash("md5").update(`${ownerRole}\n${content}`).digest("hex")}`

    // Writes below run with owner's rights against the base tables.
    const existing = await querySnowflake(
      `SELECT DOCUMENT_ID FROM ${DOCS_TABLE} WHERE DOCUMENT_ID = ?`,
      { binds: [docId] },
    )
    if (existing.length > 0) {
      return Response.json({ error: "Document already exists in this group", documentId: docId }, { status: 409 })
    }

    const chunks = chunkText(content)
    const stagePath = stageFile ? `${STAGE}/${stageFile}` : null

    await querySnowflake(
      `INSERT INTO ${DOCS_TABLE}
        (DOCUMENT_ID, FILE_NAME, FILE_HASH, FILE_SIZE, TOTAL_PAGES, SOURCE, STAGE_FILE_PATH, OWNER_ROLE, UPLOADED_BY)
       VALUES (?, ?, ?, ?, ?, 'app_upload', ?, ?, ?)`,
      { binds: [docId, fileName, fileHash, fileSize, chunks.length, stagePath, ownerRole, ctx.user] },
    )

    for (let i = 0; i < chunks.length; i++) {
      const chunkId = `${docId}_chunk_${String(i).padStart(4, "0")}`
      await querySnowflake(
        `INSERT INTO ${CHUNKS_TABLE}
          (CHUNK_ID, DOCUMENT_ID, FILE_NAME, CHUNK_INDEX, PAGE_NUMBER, CHUNK_TEXT, CHUNK_LENGTH, OWNER_ROLE)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        { binds: [chunkId, docId, fileName, i, 1, chunks[i], chunks[i].length, ownerRole] },
      )
    }

    return Response.json({
      documentId: docId,
      fileName,
      ownerRole,
      chunksCreated: chunks.length,
      message: `Document saved. ${chunks.length} chunks indexed for Cortex Search.`,
    })
  } catch (e) {
    return errorResponse(e, "Ingest failed")
  }
}
