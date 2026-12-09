import { querySnowflake } from "@/lib/snowflake"
import { errorResponse, getCallerContext, GroupAccessError } from "@/lib/groups"

export const dynamic = "force-dynamic"

export async function POST(req: Request) {
  try {
    const body = await req.json()
    const { text, fields } = body as { text: string; fields: string[] }

    if (!text || !fields?.length) {
      return Response.json({ error: "text and fields are required" }, { status: 400 })
    }

    const uniqueFields = [...new Set(fields.map((f: string) => String(f).trim()).filter(Boolean))]
    if (!uniqueFields.length) {
      return Response.json({ error: "No valid fields provided" }, { status: 400 })
    }
    // Field names are embedded as SQL string literals, so only a strict charset is allowed
    // (no quotes or backslashes). Adopted from the ACE 20261121 version.
    const FIELD_NAME = /^[A-Za-z0-9_\- \u4e00-\u9fff]{1,50}$/
    if (uniqueFields.length > 30 || !uniqueFields.every(f => FIELD_NAME.test(f))) {
      return Response.json(
        { error: "Field names may only contain letters, digits, spaces, _ or - (max 50 chars, 30 fields)" },
        { status: 400 },
      )
    }
    // Only members of at least one app group may use the extraction endpoint.
    const ctx = await getCallerContext()
    if (ctx.groups.length === 0) throw new GroupAccessError("Not a member of any app group")
    const fieldsArray = uniqueFields.map((f: string) => `'${f}'`).join(", ")
    const rows = await querySnowflake(
      `SELECT AI_EXTRACT(?, [${fieldsArray}]) AS result`,
      { binds: [text] },
    )

    const raw = rows[0]?.RESULT
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    return Response.json(parsed)
  } catch (e) {
    return errorResponse(e, "Extraction failed")
  }
}
