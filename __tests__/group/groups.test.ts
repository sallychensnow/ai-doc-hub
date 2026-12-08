import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("../../lib/snowflake", () => ({ querySnowflake: vi.fn() }))
import { querySnowflake } from "../../lib/snowflake"
import { assertInGroup, getCallerContext, searchFilterForGroups, GroupAccessError } from "../../lib/groups"
import { isGroupStageFile, groupTempPrefix } from "../../lib/stage"

const q = vi.mocked(querySnowflake)
const APP_GROUPS = [
  { OWNER_ROLE: "TEAM_A_DOC_ROLE", GROUP_LABEL: "TEAM_A" },
  { OWNER_ROLE: "TEAM_B_DOC_ROLE", GROUP_LABEL: "TEAM_B" },
  { OWNER_ROLE: "TEAM_C_DOC_ROLE", GROUP_LABEL: "TEAM_C" },
]

describe("getCallerContext", () => {
  beforeEach(() => vi.clearAllMocks())

  it("returns only groups whose role is in the caller session", async () => {
    q.mockResolvedValueOnce(APP_GROUPS)
      .mockResolvedValueOnce([{ CALLER_USER: "U_MULTI", R0: true, R1: true, R2: false }])
    const ctx = await getCallerContext()
    expect(ctx.user).toBe("U_MULTI")
    expect(ctx.groups.map(g => g.label)).toEqual(["TEAM_A", "TEAM_B"])
    // membership check must run with caller's rights and bind the role names
    expect(q.mock.calls[1][1]).toEqual({ callersRights: true, binds: APP_GROUPS.map(g => g.OWNER_ROLE) })
  })

  it("fails closed when the caller check errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    q.mockResolvedValueOnce(APP_GROUPS).mockRejectedValueOnce(new Error("No sf-context-current-user-token header"))
    const ctx = await getCallerContext()
    expect(ctx).toEqual({ user: null, groups: [] })
  })
})

describe("assertInGroup", () => {
  beforeEach(() => vi.clearAllMocks())

  it("rejects a group the caller does not hold with 403", async () => {
    q.mockResolvedValueOnce(APP_GROUPS).mockResolvedValueOnce([{ CALLER_USER: "U_TEAM_A", R0: true, R1: false, R2: false }])
    await expect(assertInGroup("TEAM_C_DOC_ROLE")).rejects.toMatchObject({ status: 403 })
  })

  it("rejects a missing role with 400", async () => {
    await expect(assertInGroup("")).rejects.toBeInstanceOf(GroupAccessError)
    await expect(assertInGroup(undefined)).rejects.toMatchObject({ status: 400 })
  })

  it("accepts a held group", async () => {
    q.mockResolvedValueOnce(APP_GROUPS).mockResolvedValueOnce([{ CALLER_USER: "U_TEAM_A", R0: true, R1: false, R2: false }])
    const ctx = await assertInGroup("TEAM_A_DOC_ROLE")
    expect(ctx.user).toBe("U_TEAM_A")
  })
})

describe("searchFilterForGroups", () => {
  it("matches nothing without groups", () => {
    expect(searchFilterForGroups([])).toEqual({ "@eq": { OWNER_ROLE: "__NO_GROUP__" } })
  })
  it("uses @eq for one and @or for many", () => {
    expect(searchFilterForGroups([{ role: "A", label: "A" }])).toEqual({ "@eq": { OWNER_ROLE: "A" } })
    expect(searchFilterForGroups([{ role: "A", label: "A" }, { role: "B", label: "B" }])).toEqual({
      "@or": [{ "@eq": { OWNER_ROLE: "A" } }, { "@eq": { OWNER_ROLE: "B" } }],
    })
  })
})

describe("group stage paths", () => {
  it("only accepts files directly inside the group's folder", () => {
    expect(isGroupStageFile("_parse_temp/A_ROLE/x.pdf", "A_ROLE")).toBe(true)
    expect(isGroupStageFile("_parse_temp/B_ROLE/x.pdf", "A_ROLE")).toBe(false)
    expect(isGroupStageFile("_parse_temp/A_ROLE/../B_ROLE/x.pdf", "A_ROLE")).toBe(false)
    expect(isGroupStageFile("_parse_temp/A_ROLE/sub/x.pdf", "A_ROLE")).toBe(false)
    expect(isGroupStageFile("_parse_temp/A_ROLE_X/x.pdf", "A_ROLE")).toBe(false)
  })
  it("rejects unsafe role names", () => {
    expect(() => groupTempPrefix("A'; DROP")).toThrow()
  })
})
