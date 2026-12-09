-- Batch ingest for AI Doc Hub: parse files dropped on the stage and save them for a group.
-- Run as AI_DOC_HUB_OWNER_ROLE after setup.sql.
--
-- Where to put files:  @AI_DOC_HUB.RAG_CORTEX.RAG_PDF_STAGE/_batch/<GROUP DOC ROLE>/<file>
--   e.g. PUT file:///data/contracts/*.pdf @AI_DOC_HUB.RAG_CORTEX.RAG_PDF_STAGE/_batch/TEAM_A_DOC_ROLE/ AUTO_COMPRESS=FALSE;
-- The folder name decides which group can see the document (it must be listed in APP_GROUPS).
-- Files already saved (same stage path) are skipped, so the procedure can run every day.
-- Results are the same as saving from the Live Parse page: same chunking, DOCUMENT_ID and
-- FILE_HASH rules, so a file saved both ways is detected as a duplicate.
-- _batch/ is separate from the app's _parse_temp/ so /api/cleanup never removes unprocessed files.

USE ROLE AI_DOC_HUB_OWNER_ROLE;

CREATE OR REPLACE PROCEDURE AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_STAGE_FILES(
    MAX_FILES NUMBER DEFAULT 200,     -- files per run; the rest are picked up next run
    DRY_RUN BOOLEAN DEFAULT FALSE     -- TRUE: only list what would be processed
)
RETURNS VARIANT
LANGUAGE PYTHON
RUNTIME_VERSION = '3.11'
PACKAGES = ('snowflake-snowpark-python')
HANDLER = 'run'
EXECUTE AS OWNER
AS
$$
import hashlib, json, posixpath, re

SCHEMA = "AI_DOC_HUB.RAG_CORTEX"
STAGE_NAME = f"{SCHEMA}.RAG_PDF_STAGE"
STAGE = f"@{STAGE_NAME}"
INBOX = "_batch"
MAX_BYTES = 50 * 1024 * 1024          # same limit as /api/parse
EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff",
        ".txt", ".docx", ".doc", ".pptx"}  # same as the Live Parse page
SAFE_ROLE = re.compile(r"^[A-Za-z0-9_$]+$")
SAFE_PATH = re.compile(r"^[A-Za-z0-9_\-./\u4e00-\u9fff]+$")   # same as lib/stage.ts
CHUNK_SIZE, CHUNK_OVERLAP = 1000, 100


def chunk_text(text):
    """Port of chunkText() in app/api/ingest/route.ts."""
    chunks, start = [], 0
    while start < len(text):
        end = start + CHUNK_SIZE
        if end < len(text):
            sl = text[start:end + 200]
            best = max(sl.rfind("\n\n", 0, CHUNK_SIZE + 2), sl.rfind("\u3002", 0, CHUNK_SIZE + 1),
                       sl.rfind(". ", 0, CHUNK_SIZE + 2))
            if best > CHUNK_SIZE * 0.5:
                end = start + best + 1
        else:
            end = len(text)
        chunks.append(text[start:end].strip())
        start = max(end - CHUNK_OVERLAP, 0)
        if end >= len(text):
            break
    return [c for c in chunks if c]


def md5(s):
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def run(session, max_files, dry_run):
    try:
        session.sql(f"ALTER STAGE {STAGE_NAME} REFRESH").collect()
    except Exception:
        pass
    groups = {r[0] for r in session.sql(f"SELECT OWNER_ROLE FROM {SCHEMA}.APP_GROUPS").collect()}
    rows = session.sql(f"""
        SELECT d.RELATIVE_PATH, d.SIZE FROM DIRECTORY({STAGE}) d
        WHERE d.RELATIVE_PATH LIKE '{INBOX}/%/%'
          AND NOT EXISTS (SELECT 1 FROM {SCHEMA}.RAG_DOCUMENTS r
                          WHERE r.STAGE_FILE_PATH = '{STAGE}/' || d.RELATIVE_PATH)
        ORDER BY d.LAST_MODIFIED""").collect()

    out = {"saved": [], "skipped": [], "failed": [], "dry_run": bool(dry_run)}
    todo = []
    for rel, size in ((r[0], int(r[1] or 0)) for r in rows):
        parts = rel.split("/")
        role = parts[1] if len(parts) == 3 else None
        ext = posixpath.splitext(rel)[1].lower()
        if role is None:
            reason = "must be _batch/<GROUP_ROLE>/<file> (no sub-folders)"
        elif not SAFE_ROLE.match(role) or role not in groups:
            reason = f"folder {role} is not a group in APP_GROUPS"
        elif not SAFE_PATH.match(rel) or ".." in rel:
            reason = "file name has unsupported characters"
        elif ext not in EXTS:
            reason = f"file type {ext or '(none)'} not supported"
        elif size > MAX_BYTES:
            reason = "file larger than 50 MB"
        else:
            todo.append((rel, size, role))
            continue
        out["skipped"].append({"file": rel, "reason": reason})

    out["pending_after_run"] = max(len(todo) - int(max_files), 0)
    todo = todo[:int(max_files)]
    if dry_run:
        out["would_process"] = [t[0] for t in todo]
        return out

    for rel, size, role in todo:
        try:
            res = session.sql(
                f"SELECT AI_PARSE_DOCUMENT(TO_FILE('{STAGE}', '{rel}'), {{'mode': 'OCR'}})::VARCHAR"
            ).collect()[0][0]
            parsed = json.loads(res) if res else {}
            content = parsed.get("content", parsed) if isinstance(parsed, dict) else parsed
            if not isinstance(content, str):
                content = json.dumps(content, indent=2, ensure_ascii=False)
            if not content.strip():
                out["failed"].append({"file": rel, "error": "AI_PARSE_DOCUMENT returned no text"})
                continue

            doc_id = "doc_" + md5(f"{role}\n{content}")
            if session.sql(f"SELECT 1 FROM {SCHEMA}.RAG_DOCUMENTS WHERE DOCUMENT_ID = ?",
                           params=[doc_id]).collect():
                out["skipped"].append({"file": rel, "reason": f"same content already saved for group ({doc_id})"})
                continue

            chunks = chunk_text(content)
            file_name = posixpath.basename(rel)
            session.sql("BEGIN").collect()
            try:
                session.sql(
                    f"""INSERT INTO {SCHEMA}.RAG_DOCUMENTS
                        (DOCUMENT_ID, FILE_NAME, FILE_HASH, FILE_SIZE, TOTAL_PAGES, SOURCE, STAGE_FILE_PATH, OWNER_ROLE, UPLOADED_BY)
                        VALUES (?, ?, ?, ?, ?, 'batch_task', ?, ?, ?)""",
                    params=[doc_id, file_name, md5(content), size, len(chunks), f"{STAGE}/{rel}", role,
                            "BATCH_TASK"]).collect()
                for i, c in enumerate(chunks):
                    session.sql(
                        f"""INSERT INTO {SCHEMA}.RAG_CHUNKS
                            (CHUNK_ID, DOCUMENT_ID, FILE_NAME, CHUNK_INDEX, PAGE_NUMBER, CHUNK_TEXT, CHUNK_LENGTH, OWNER_ROLE)
                            VALUES (?, ?, ?, ?, 1, ?, ?, ?)""",
                        params=[f"{doc_id}_chunk_{i:04d}", doc_id, file_name, i, c, len(c), role]).collect()
                session.sql("COMMIT").collect()
            except Exception:
                session.sql("ROLLBACK").collect()
                raise
            out["saved"].append({"file": rel, "group": role, "documentId": doc_id, "chunks": len(chunks)})
        except Exception as e:
            out["failed"].append({"file": rel, "error": str(e)[:300]})
    out["counts"] = {k: len(out[k]) for k in ("saved", "skipped", "failed")}
    return out
$$;

-- Daily task (02:00 Beijing time). Needs EXECUTE TASK on the account for the owner role:
--   USE ROLE ACCOUNTADMIN; GRANT EXECUTE TASK ON ACCOUNT TO ROLE AI_DOC_HUB_OWNER_ROLE;
CREATE OR REPLACE TASK AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_DAILY
  WAREHOUSE = AI_DOC_WH
  SCHEDULE = 'USING CRON 0 2 * * * Asia/Shanghai'
  USER_TASK_TIMEOUT_MS = 14400000           -- 4 hours
  COMMENT = 'Parse files under RAG_PDF_STAGE/_batch/<GROUP_ROLE>/ and save them for that group'
AS
  CALL AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_STAGE_FILES(200, FALSE);

ALTER TASK AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_DAILY RESUME;

-- Check results:
--   SELECT SCHEDULED_TIME, STATE, RETURN_VALUE, ERROR_MESSAGE
--   FROM TABLE(AI_DOC_HUB.INFORMATION_SCHEMA.TASK_HISTORY(TASK_NAME => 'BATCH_INGEST_DAILY'))
--   ORDER BY SCHEDULED_TIME DESC LIMIT 10;
-- Run now:   EXECUTE TASK AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_DAILY;
-- Dry run:   CALL AI_DOC_HUB.RAG_CORTEX.BATCH_INGEST_STAGE_FILES(200, TRUE);
