import { describe, expect, test } from "vitest"

import { createDynamicDraft, dynamicDraftFromTask, withListedTargets } from "~lib/dynamic-draft"
import { PLATFORM_CATALOG } from "~platforms/catalog"
import { LISTED_ARTICLE_PLATFORM_IDS, LISTED_DYNAMIC_PLATFORM_IDS, LISTED_PLATFORM_IDS, PLATFORM_IDS, type PublishTaskV1 } from "~types/protocol"

describe("listed platforms", () => {
  test("users only see platforms that passed an end-to-end check", () => {
    expect(PLATFORM_IDS).toHaveLength(63)
    expect(LISTED_PLATFORM_IDS).toHaveLength(43)
    expect(LISTED_DYNAMIC_PLATFORM_IDS).toHaveLength(15)
    expect(LISTED_ARTICLE_PLATFORM_IDS).toHaveLength(28)
    for (const id of ["sohu-article", "douban-post", "medium-article", "bsky-post"]) expect(LISTED_PLATFORM_IDS).not.toContain(id)
    for (const id of ["zsxq-article", "bilibili-post", "xiaohongshu"]) expect(LISTED_PLATFORM_IDS).toContain(id)
  })

  test("hidden platforms keep their place in the catalog", () => {
    expect(PLATFORM_CATALOG.filter(entry => "hidden" in entry && entry.hidden).map(entry => entry.id)).toHaveLength(20)
  })

  test("a saved draft drops picks of hidden platforms", () => {
    const draft = { ...createDynamicDraft(), selected: ["weibo-post", "douban-post", "x-post"] as never }
    expect(withListedTargets(draft).selected).toEqual(["weibo-post", "x-post"])
    const clean = { ...createDynamicDraft(), selected: ["weibo-post"] as never }
    expect(withListedTargets(clean)).toBe(clean)
  })

  test("an imported task only picks listed platforms", () => {
    const article = { title: "t", html: "<p>b</p>", markdown: "b", tags: [] }
    const task = { targets: ["weibo-post", "douban-post"], article, assets: [], source: { vaultPath: "v", contentHash: "h" } } as unknown as PublishTaskV1
    expect(dynamicDraftFromTask(task).selected).toEqual(["weibo-post"])
  })
})

describe("distinctShortLabels", () => {
  test("spells out short names that two listed platforms share", async () => {
    const { distinctShortLabels } = await import("~platforms/config")
    const names = distinctShortLabels(LISTED_PLATFORM_IDS)
    expect([names["x-article"], names["x-post"]]).toEqual(["X 文章", "X 动态"])
    expect([names["xueqiu-article"], names["xueqiu-post"]]).toEqual(["雪球文章", "雪球动态"])
    expect([names["zsxq-article"], names["zsxq-post"]]).toEqual(["知识星球文章", "知识星球主题"])
    expect(names.zhihu).toBe("知乎")
    expect(new Set(Object.values(names)).size).toBe(LISTED_PLATFORM_IDS.length)
  })
})
