import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("../../lib/snowflake", () => ({ querySnowflake: vi.fn() }))
import { querySnowflake } from "../../lib/snowflake"
import { removeStageFile } from "../../lib/stage"
import { POST as extract } from "../../app/api/extract/route"
import { POST as parse } from "../../app/api/parse/route"

const q = vi.mocked(querySnowflake)
const groupsOk = () => q.mockResolvedValueOnce([{ OWNER_ROLE: "A_ROLE", GROUP_LABEL: "A" }])
  .mockResolvedValueOnce([{ CALLER_USER: "U", R0: true }])

describe("removeStageFile (exact match)", () => {
  beforeEach(() => vi.clearAllMocks())
  it("removes the folder with an exact, escaped PATTERN", async () => {
    q.mockResolvedValueOnce([{ name: "x", result: "removed" }])
    expect(await removeStageFile("_parse_temp/A_ROLE/1a_b-c.pdf")).toBe(true)
    expect(String(q.mock.calls[0][0])).toBe(
      "REMOVE '@AI_DOC_HUB.RAG_CORTEX.RAG_PDF_STAGE/_parse_temp/A_ROLE/' PATTERN = '1a_b[-]c[.]pdf'")
  })
  it("returns false when nothing was removed", async () => {
    q.mockResolvedValueOnce([])
    expect(await removeStageFile("_parse_temp/A_ROLE/x.pdf")).toBe(false)
  })
  it("rejects unsafe paths without querying", async () => {
    expect(await removeStageFile("../x.pdf")).toBe(false)
    expect(await removeStageFile("_parse_temp/A_ROLE/")).toBe(false)
    expect(q).not.toHaveBeenCalled()
  })
})

describe("AI_EXTRACT field allowlist", () => {
  beforeEach(() => vi.clearAllMocks())
  const req = (fields: string[]) => new Request("http://x/api/extract", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "t", fields }) })
  it("rejects quotes / injection attempts with 400 and runs no query", async () => {
    const res = await extract(req(["a'], 'x') AS r; DROP TABLE t; --"]))
    expect(res.status).toBe(400)
    expect(q).not.toHaveBeenCalled()
  })
  it("accepts normal and Chinese field names", async () => {
    groupsOk()
    q.mockResolvedValueOnce([{ RESULT: { response: { invoice_number: "1" } } }])
    const res = await extract(req(["invoice_number", "卖方 名称"]))
    expect(res.status).toBe(200)
  })
})

describe("upload size cap", () => {
  it("rejects files over 50 MB with 413 before any query", async () => {
    vi.clearAllMocks()
    const fd = new FormData()
    fd.append("file", new File([new Uint8Array(50 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" }))
    fd.append("ownerRole", "A_ROLE")
    const res = await parse(new Request("http://x/api/parse", { method: "POST", body: fd }))
    expect(res.status).toBe(413)
    expect(q).not.toHaveBeenCalled()
  })
})
