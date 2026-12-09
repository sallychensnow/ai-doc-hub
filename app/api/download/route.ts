import { querySnowflake } from "@/lib/snowflake"
import { getVisibleDocument } from "@/lib/groups"
import { DOCS_TABLE } from "@/lib/config"
import { STAGE, isSafePath, toRelativePath } from "@/lib/stage"

export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const docId = url.searchParams.get("id")
    if (!docId) {
      return new Response("Missing id parameter", { status: 400 })
    }

    // 1. Visibility check with caller's rights (row access policy on the view).
    //    Not found and "other group's document" both return 404.
    const doc = await getVisibleDocument(docId)
    if (!doc || !doc.STAGE_FILE_PATH) {
      return new Response("Document not found", { status: 404 })
    }
    const relPath = toRelativePath(String(doc.STAGE_FILE_PATH))
    if (!isSafePath(relPath)) {
      return new Response("Invalid stage path", { status: 400 })
    }

    // 2. Presigned URL with owner's rights (end users have no direct stage privilege).
    //    GET_PRESIGNED_URL does not accept a bind variable as the path, so the path comes
    //    from the base-table row of the document/group verified in step 1.
    const rows = await querySnowflake(
      `SELECT GET_PRESIGNED_URL(${STAGE}, REPLACE(STAGE_FILE_PATH, '${STAGE}/', ''), 3600) AS URL
         FROM ${DOCS_TABLE} WHERE DOCUMENT_ID = ? AND OWNER_ROLE = ?`,
      { binds: [docId, String(doc.OWNER_ROLE)] },
    )
    if (!rows.length || !rows[0].URL) {
      return new Response("Document not found", { status: 404 })
    }

    const fileName = String(doc.FILE_NAME)
    const presignedUrl = rows[0].URL as string

    // Fetch the file via presigned URL
    const fileRes = await fetch(presignedUrl)
    if (!fileRes.ok) {
      return new Response("Failed to fetch file from stage", { status: 502 })
    }

    const body = fileRes.body
    const encoded = encodeURIComponent(fileName)
    const ext = fileName.split(".").pop()?.toLowerCase() || "pdf"
    const mimeTypes: Record<string, string> = {
      pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
      tif: "image/tiff", tiff: "image/tiff", txt: "text/plain",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }

    return new Response(body, {
      headers: {
        "Content-Type": mimeTypes[ext] || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`,
      },
    })
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Download failed", { status: 500 })
  }
}
