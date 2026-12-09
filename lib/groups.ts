/**
 * Group (role) based sharing.
 *
 * A "group" is a Snowflake role listed in APP_GROUPS.OWNER_ROLE. A user belongs to a group
 * when that role is active in their session (primary or secondary, directly granted or
 * inherited), which is exactly what IS_ROLE_IN_SESSION checks.
 *
 * The membership check runs with caller's rights, so it sees the real user's roles. It
 * fails closed: if the caller identity is missing or the check errors, the user has no
 * groups and every group-scoped operation is refused.
 */
import { querySnowflake } from "@/lib/snowflake"
import { DOCS_VIEW, GROUPS_TABLE, APP_WAREHOUSE } from "@/lib/config"

export interface Group {
  role: string
  label: string
}

export interface CallerContext {
  user: string | null
  groups: Group[]
}

export class GroupAccessError extends Error {
  status: number
  constructor(message: string, status = 403) {
    super(message)
    this.status = status
  }
}

/** Groups configured for the app (owner's rights; the config table is not user-readable). */
export async function listAppGroups(): Promise<Group[]> {
  const rows = await querySnowflake(
    `SELECT OWNER_ROLE, GROUP_LABEL FROM ${GROUPS_TABLE} ORDER BY GROUP_LABEL, OWNER_ROLE`,
  )
  return rows.map(r => ({ role: String(r.OWNER_ROLE), label: String(r.GROUP_LABEL ?? r.OWNER_ROLE) }))
}

/** The calling user and the app groups whose role is active in the caller's session. */
export async function getCallerContext(): Promise<CallerContext> {
  const all = await listAppGroups()
  try {
    const checks = all.map((_, i) => `IS_ROLE_IN_SESSION(?) AS R${i}`)
    const rows = await querySnowflake(
      `SELECT CURRENT_USER() AS CALLER_USER${checks.length ? ", " + checks.join(", ") : ""}`,
      { callersRights: true, binds: all.map(g => g.role) },
    )
    const row = rows[0] ?? {}
    const user = row.CALLER_USER ? String(row.CALLER_USER) : null
    const groups = all.filter((_, i) => row[`R${i}`] === true)
    return { user, groups }
  } catch (e) {
    console.error("[groups] caller membership check failed:", e instanceof Error ? e.message : e)
    return { user: null, groups: [] }
  }
}

/** Throws GroupAccessError(403) unless the caller holds `role`. Returns the caller context. */
export async function assertInGroup(role: string | undefined | null): Promise<CallerContext> {
  if (!role) throw new GroupAccessError("ownerRole is required", 400)
  const ctx = await getCallerContext()
  if (!ctx.groups.some(g => g.role === role)) {
    throw new GroupAccessError(`Not a member of group ${role}`)
  }
  return ctx
}

/**
 * Look up a document through the caller's row-access-filtered view. Returns null when the
 * document does not exist OR belongs to a group the caller is not in (indistinguishable
 * on purpose, so other groups' document ids are not confirmed).
 */
export async function getVisibleDocument(docId: string): Promise<Record<string, any> | null> {
  const rows = await querySnowflake(
    `SELECT DOCUMENT_ID, FILE_NAME, FILE_HASH, STAGE_FILE_PATH, OWNER_ROLE
       FROM ${DOCS_VIEW} WHERE DOCUMENT_ID = ?`,
    { callersRights: true, warehouse: APP_WAREHOUSE, binds: [docId] },
  )
  return rows[0] ?? null
}

/** Cortex Search filter that limits results to the given groups ("match nothing" if none). */
export function searchFilterForGroups(groups: Group[]): Record<string, unknown> {
  if (groups.length === 0) return { "@eq": { OWNER_ROLE: "__NO_GROUP__" } }
  if (groups.length === 1) return { "@eq": { OWNER_ROLE: groups[0].role } }
  return { "@or": groups.map(g => ({ "@eq": { OWNER_ROLE: g.role } })) }
}

/** Map an error to a JSON response, keeping the 403/400 from GroupAccessError. */
export function errorResponse(e: unknown, fallback: string): Response {
  if (e instanceof GroupAccessError) {
    return Response.json({ error: e.message }, { status: e.status })
  }
  return Response.json({ error: e instanceof Error ? e.message : fallback }, { status: 500 })
}
