import { querySnowflake } from "@/lib/snowflake"
import { DATA_SCHEMA } from "@/lib/config"

export const STAGE_NAME = `${DATA_SCHEMA}.RAG_PDF_STAGE`
export const STAGE = `@${STAGE_NAME}`
export const TEMP_PREFIX = "_parse_temp"

// Role names are identifiers; only these characters are allowed in a stage path segment.
const SAFE_ROLE = /^[A-Za-z0-9_$]+$/

/** Stage folder for a group's uploads: _parse_temp/<OWNER_ROLE>. */
export function groupTempPrefix(ownerRole: string): string {
  if (!SAFE_ROLE.test(ownerRole)) throw new Error(`Invalid group role name: ${ownerRole}`)
  return `${TEMP_PREFIX}/${ownerRole}`
}

/** True when `stageFile` is a safe path inside the group's stage folder. */
export function isGroupStageFile(stageFile: string, ownerRole: string): boolean {
  return SAFE_ROLE.test(ownerRole)
    && isSafePath(stageFile)
    && stageFile.startsWith(`${TEMP_PREFIX}/${ownerRole}/`)
    && !stageFile.slice(`${TEMP_PREFIX}/${ownerRole}/`.length).includes("/")
}

// Only allow safe characters in stage paths that get interpolated into SQL.
const SAFE_PATH = /^[A-Za-z0-9_\-./\u4e00-\u9fff]+$/

/** Turn an arbitrary uploaded filename into a stage-safe name (keeps CJK). */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9_\-.\u4e00-\u9fff]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^\.+/, "")
  return cleaned.slice(-120) || "file"
}

/** Convert "@DB.SCHEMA.STAGE/path" (or a bare path) to a path relative to the stage. */
export function toRelativePath(stagePath: string): string {
  return stagePath.replace(new RegExp(`^@?${STAGE_NAME.replace(/\./g, "\\.")}/`, "i"), "")
}

export function isSafePath(p: string): boolean {
  return SAFE_PATH.test(p) && !p.includes("..") && !p.startsWith("/")
}

/** Sync the stage directory table so Snowsight / DIRECTORY() reflect PUT/REMOVE. */
export async function refreshStage(): Promise<void> {
  try {
    await querySnowflake(`ALTER STAGE ${STAGE_NAME} REFRESH`)
  } catch {
    // Directory table may be disabled; not fatal for the app.
  }
}

/** Regex-escape a stage path for REMOVE ... PATTERN (paths are already SAFE_PATH-checked). */
function patternFor(name: string): string {
  return name.replace(/[.\-]/g, c => `[${c}]`)
}

/**
 * Remove exactly one file from the stage (owner's rights). Returns true only if a file was
 * actually removed. Callers must first prove the caller may touch the file (group check).
 *
 * `REMOVE '@stage/dir/a.pdf'` is a PREFIX match (it would also delete a.pdf.bak), so the
 * folder is REMOVEd with PATTERN = the exact file name. PATTERN must match the whole path
 * relative to that folder, so files in sub-folders or with longer names are not touched.
 * (Adopted from the ACE 20261121 version.)
 */
export async function removeStageFile(relPath: string): Promise<boolean> {
  if (!relPath || !isSafePath(relPath)) return false
  const slash = relPath.lastIndexOf("/")
  const dir = slash >= 0 ? relPath.slice(0, slash + 1) : ""
  const name = relPath.slice(slash + 1)
  if (!name) return false
  const rows = await querySnowflake(`REMOVE '${STAGE}/${dir}' PATTERN = '${patternFor(name)}'`)
  return rows.some(r => String(r.result ?? r.RESULT ?? "").toLowerCase() === "removed")
}
