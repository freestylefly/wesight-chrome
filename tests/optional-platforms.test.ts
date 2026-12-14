import { afterEach, describe, expect, it, vi } from "vitest"

import { postTextLength } from "~lib/dynamic-draft"
import { assertPlatformPermission, ensurePlatformContentScript, isPermissionFailure, PlatformPermissionError, syncOptionalContentScripts } from "~lib/optional-platforms"

const STATIC_MATCHES = ["https://www.zhihu.com/*", "https://zhuanlan.zhihu.com/*", "https://juejin.cn/*", "https://passport.juejin.cn/*", "https://mp.toutiao.com/*", "https://sso.toutiao.com/*", "https://passport.bilibili.com/*"]

function mockChrome(granted: (origin: string) => boolean) {
  const registered: { id: string; js?: string[]; matches: string[]; runAt?: string; persistAcrossSessions?: boolean }[] = []
  const scripting = {
    getRegisteredContentScripts: vi.fn(async () => registered.map(script => ({ ...script }))),
    registerContentScripts: vi.fn(async (scripts: { id: string; js?: string[]; matches: string[]; runAt?: string; persistAcrossSessions?: boolean }[]) => {
      await new Promise(resolve => setTimeout(resolve, 5))
      if (registered.some(script => script.id === scripts[0]!.id)) throw new Error("Duplicate script ID")
      registered.push(...scripts)
    }),
    updateContentScripts: vi.fn(async (scripts: { id: string; js?: string[]; matches: string[]; runAt?: string; persistAcrossSessions?: boolean }[]) => {
      registered.splice(0, registered.length, ...scripts)
    }),
    unregisterContentScripts: vi.fn(async () => { registered.splice(0) }),
    executeScript: vi.fn(async () => [])
  }
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ content_scripts: [{ matches: STATIC_MATCHES, js: ["platform.js"] }] }) },
    permissions: { contains: vi.fn(async ({ origins }: { origins: string[] }) => origins.every(granted)) },
    scripting
  })
  return { registered, scripting }
}

afterEach(() => { vi.unstubAllGlobals() })

describe("optional platform content scripts", () => {
  it("never registers a second copy on hosts the manifest script covers", async () => {
    const { registered } = mockChrome(origin => STATIC_MATCHES.includes(origin) || origin === "https://t.bilibili.com/*")
    await syncOptionalContentScripts()
    const matches = registered[0]?.matches ?? []
    expect(matches).toContain("https://t.bilibili.com/*")
    expect(matches.filter(origin => STATIC_MATCHES.includes(origin))).toEqual([])
  })

  it("registers nothing when only bundled hosts are allowed", async () => {
    const { registered, scripting } = mockChrome(origin => STATIC_MATCHES.includes(origin))
    await syncOptionalContentScripts()
    expect(registered).toEqual([])
    expect(scripting.registerContentScripts).not.toHaveBeenCalled()
  })

  it("serializes overlapping syncs and skips redundant updates when matches are unchanged", async () => {
    const { registered, scripting } = mockChrome(() => true)
    await Promise.all([syncOptionalContentScripts(), syncOptionalContentScripts(), syncOptionalContentScripts()])
    expect(registered).toHaveLength(1)
    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1)
    expect(scripting.updateContentScripts).not.toHaveBeenCalled()
  })

  it("updates the registered script when newly granted origins change", async () => {
    const allowed = new Set<string>(["https://t.bilibili.com/*"])
    const { registered, scripting } = mockChrome(origin => STATIC_MATCHES.includes(origin) || allowed.has(origin))
    await syncOptionalContentScripts()
    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1)
    expect(scripting.updateContentScripts).not.toHaveBeenCalled()

    allowed.add("https://wx.zsxq.com/*")
    await syncOptionalContentScripts()
    expect(scripting.updateContentScripts).toHaveBeenCalledTimes(1)
    expect(registered[0]?.matches).toContain("https://wx.zsxq.com/*")
  })

  it("injects the static platform content script files into a tab on demand", async () => {
    const { scripting } = mockChrome(() => true)
    await expect(ensurePlatformContentScript(42)).resolves.toBe(true)
    expect(scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 42 },
      files: ["platform.js"]
    })
  })
})

describe("postTextLength", () => {
  it("counts an emoji once and includes appended hashtags", () => {
    expect(postTextLength({ body: "hi 👋🏽", tags: [] })).toBe(4)
    expect(postTextLength({ body: "hi", tags: ["#tag", "two"] })).toBe("hi\n\n#tag #two".length)
  })
})

describe("missing site access", () => {
  it("fails an ungranted optional platform with a message the 授权并重试 button recognises", async () => {
    mockChrome(() => false)
    const error = await assertPlatformPermission("cnblogs-article", "博客园文章").catch(reason => reason)
    expect(error).toBeInstanceOf(PlatformPermissionError)
    expect(isPermissionFailure(error.message)).toBe(true)
    expect(isPermissionFailure("打开编辑页失败：网络错误")).toBe(false)
  })

  it("never blocks bundled platforms", async () => {
    mockChrome(() => false)
    await expect(assertPlatformPermission("zhihu", "知乎专栏")).resolves.toBeUndefined()
  })

  it("registers the script before an optional platform's tab opens", async () => {
    const { registered } = mockChrome(() => true)
    await assertPlatformPermission("cnblogs-article", "博客园文章")
    expect(registered[0]?.matches).toContain("https://i.cnblogs.com/*")
  })
})
