import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("../../lib/snowflake", () => ({ querySnowflake: vi.fn() }))
import { querySnowflake } from "../../lib/snowflake"
import { POST as ingest } from "../../app/api/ingest/route"
import { DELETE as del } from "../../app/api/delete/route"
import { GET as search } from "../../app/api/search/route"

const q = vi.mocked(querySnowflake)
const APP_GROUPS = [
  { OWNER_ROLE: "TEAM_A_DOC_ROLE", GROUP_LABEL: "TEAM_A" },
  { OWNER_ROLE: "TEAM_C_DOC_ROLE", GROUP_LABEL: "TEAM_C" },
]
const asTeamA = () => q.mockResolvedValueOnce(APP_GROUPS).mockResolvedValueOnce([{ CALLER_USER: "U_TEAM_A", R0: true, R1: false }])

function jsonReq(url: string, body: unknown) {
  return new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
}

describe("POST /api/ingest", () => {
  beforeEach(() => vi.clearAllMocks())

  it("403 when ingesting into a group the caller does not hold; nothing written", async () => {
    asTeamA()
    const res = await ingest(jsonReq("http://x/api/ingest", { fileName: "a.txt", fileSize: 1, content: "hello", ownerRole: "TEAM_C_DOC_ROLE" }))
    expect(res.status).toBe(403)
    expect(q.mock.calls.some(c => /INSERT/i.test(String(c[0])))).toBe(false)
  })

  it("400 when stageFile points into another group's folder", async () => {
    asTeamA()
    const res = await ingest(jsonReq("http://x/api/ingest", {
      fileName: "a.txt", fileSize: 1, content: "hello",
      ownerRole: "TEAM_A_DOC_ROLE", stageFile: "_parse_temp/TEAM_C_DOC_ROLE/a.txt",
    }))
    expect(res.status).toBe(400)
  })

  it("writes OWNER_ROLE and UPLOADED_BY for a held group", async () => {
    asTeamA()
    q.mockResolvedValue([]) // existence check + inserts
    const res = await ingest(jsonReq("http://x/api/ingest", {
      fileName: "a.txt", fileSize: 5, content: "hello", ownerRole: "TEAM_A_DOC_ROLE",
      stageFile: "_parse_temp/TEAM_A_DOC_ROLE/a.txt",
    }))
    expect(res.status).toBe(200)
    const docInsert = q.mock.calls.find(c => /INSERT INTO [\s\S]*RAG_DOCUMENTS/.test(String(c[0])))!
    const binds = (docInsert[1] as { binds: unknown[] }).binds
    expect(binds.slice(-2)).toEqual(["TEAM_A_DOC_ROLE", "U_TEAM_A"])
    const chunkInsert = q.mock.calls.find(c => /INSERT INTO [\s\S]*RAG_CHUNKS/.test(String(c[0])))!
    expect((chunkInsert[1] as { binds: unknown[] }).binds.at(-1)).toBe("TEAM_A_DOC_ROLE")
  })
})

describe("DELETE /api/delete", () => {
  beforeEach(() => vi.clearAllMocks())

  it("404 when the document is not visible through the caller's view; nothing deleted", async () => {
    q.mockResolvedValueOnce([]) // caller view lookup
    const res = await del(new Request("http://x/api/delete?id=doc_other", { method: "DELETE" }))
    expect(res.status).toBe(404)
    expect(q.mock.calls[0][1]).toMatchObject({ callersRights: true, warehouse: "AI_DOC_WH" })
    expect(q.mock.calls.some(c => /^\s*DELETE/i.test(String(c[0])))).toBe(false)
  })
})

describe("GET /api/search", () => {
  beforeEach(() => vi.clearAllMocks())

  it("filters on the caller's groups and drops anything else", async () => {
    asTeamA()
    q.mockResolvedValueOnce([{ RESULT: { results: [
      { CHUNK_TEXT: "a", OWNER_ROLE: "TEAM_A_DOC_ROLE" },
      { CHUNK_TEXT: "b", OWNER_ROLE: "TEAM_C_DOC_ROLE" },
    ] } }])
    const res = await search(new Request("http://x/api/search?q=hello"))
    const json = await res.json()
    expect(json.results.map((r: { chunkText: string }) => r.chunkText)).toEqual(["a"])
    const body = JSON.parse((q.mock.calls[2][1] as { binds: string[] }).binds[0])
    expect(body.filter).toEqual({ "@eq": { OWNER_ROLE: "TEAM_A_DOC_ROLE" } })
  })

  it("returns nothing and does not search when the caller has no groups", async () => {
    q.mockResolvedValueOnce(APP_GROUPS).mockResolvedValueOnce([{ CALLER_USER: "U_NONE", R0: false, R1: false }])
    const res = await search(new Request("http://x/api/search?q=hello"))
    expect((await res.json()).results).toEqual([])
    expect(q).toHaveBeenCalledTimes(2)
  })
})
