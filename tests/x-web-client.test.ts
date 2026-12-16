import { readAccountPage } from "~lib/account-page"
import { discoverXApi, xPublicScriptUrl, xWebArticleChunks, XArticleApi } from "~lib/x-article-api"
import { attachXPostNativeImages } from "~lib/x-post-native-media"
import { prepareXPostNativeText } from "~lib/x-post-native-text"
import { xAccountHandle, xSignedOut } from "~platforms/dom"

// X's newer web client ("x-web"): no data-testid markers, hashed ES modules and renamed GraphQL operations.
const base = "https://abs.twimg.com/x-web/x-web/assets/"
const accountMenu = '<button aria-haspopup="menu" aria-label="账号菜单"><img alt="@fixture_user" src="https://pbs.twimg.com/profile_images/1/a.jpg"><span>向明</span><span>@</span><span>fixture_user</span></button>'
const post = (text = "", media = "") => `<div role="dialog" data-composer="v1"><img alt="@fixture_user" src="https://pbs.twimg.com/profile_images/1/a.jpg"><textarea aria-multiline="true">${text}</textarea><div id="media">${media}</div><button>添加媒体</button><input type="file" multiple aria-hidden="true"><button aria-disabled="true">发帖</button></div>`

beforeEach(() => {
  document.head.innerHTML = ""
  vi.stubGlobal("location", new URL("https://x.com/compose/post"))
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList)
  vi.spyOn(history, "replaceState").mockImplementation((_state, _unused, url) => {
    if (url) vi.stubGlobal("location", new URL(String(url), "https://x.com"))
  })
})
afterEach(() => { document.head.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe("account", () => {
  test("reads the handle from the account menu avatar", () => {
    document.body.innerHTML = accountMenu
    expect(xAccountHandle()).toBe("fixture_user")
    expect(readAccountPage("x-article")).toEqual({ state: "logged_in", name: "fixture_user" })
    expect(readAccountPage("x-post")).toEqual({ state: "logged_in", name: "fixture_user" })
    document.body.innerHTML = `<div aria-hidden="true">${accountMenu}</div>${post()}`
    expect(readAccountPage("x-post")).toEqual({ state: "logged_in", name: "fixture_user" })
  })
  test("does not mistake other people's avatars for the current account", () => {
    document.body.innerHTML = '<article><button aria-haspopup="menu"><img alt="@author"></button></article><a href="/suggested"><img alt="@suggested"></a><div role="dialog"><button aria-haspopup="dialog"><img alt="@dialog_user"></button></div>'
    expect(xAccountHandle()).toBeUndefined()
    expect(readAccountPage("x-article")).toEqual({ state: "unknown" })
  })
  test("recognises a signed-out page from its entry script", () => {
    document.body.innerHTML = "<main></main>"
    expect(xSignedOut()).toBe(false)
    document.head.innerHTML = '<link rel="modulepreload" href="https://abs.twimg.com/x-web/x-web/entry-client-logged-out-abc.js">'
    expect(xSignedOut()).toBe(true)
    expect(readAccountPage("x-article")).toEqual({ state: "login_required" })
  })
})

describe("article API", () => {
  const routes = 'a=N(`/_root-detail/compose/articles/`)({component:M(()=>L(()=>import(`./list.js`),d([1])))}),b=N(`/_root-detail/compose/articles/edit/$id/`)({loader:j(()=>L(()=>import(`./loader.js`),d([2]))),component:M(()=>L(()=>import(`./edit.js`),d([3])))})'
  const descriptor = (id: string, name: string) => `params:{id:\`${id}\`,metadata:{},name:\`${name}\`,operationKind:\`mutation\`,text:null}`
  const files: Record<string, string> = {
    "startup-aaa.js": "r.set(`Authorization`,`Bearer AAAAAtest%3Dtoken`)",
    "startup-dynamic-bbb.js": routes,
    "list.js": 'import{t}from"./create.js";import{a}from"./startup-aaa.js";', "loader.js": "", "edit.js": 'import{t}from"./editor.js";',
    "create.js": descriptor("create-id", "articleComposerCreateDraftMutation"), "editor.js": descriptor("cover-id", "articleComposerUpdateCoverMutation")
  }
  const requested: string[] = []
  beforeEach(() => {
    requested.length = 0
    document.head.innerHTML = `<link rel="modulepreload" href="${base}startup-vendor-ccc.js"><link rel="modulepreload" href="${base}startup-dynamic-bbb.js"><script type="module" src="${base}startup-aaa.js"></script>`
    vi.stubGlobal("performance", { getEntriesByType: () => [] })
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async ({ url }: { url: string }) => {
      requested.push(url.slice(base.length)); const value = files[url.slice(base.length)]
      return value === undefined ? { ok: false } : { ok: true, value }
    }) } })
  })
  test("finds the operations through the article routes and sends them without feature flags", async () => {
    const config = await discoverXApi()
    expect(config).toEqual({ bearer: "Bearer AAAAAtest%3Dtoken", operations: {
      ArticleEntityDraftCreate: { id: "create-id", features: [], name: "articleComposerCreateDraftMutation" },
      ArticleEntityUpdateCoverMedia: { id: "cover-id", features: [], name: "articleComposerUpdateCoverMutation" }
    } })
    expect(new Set(requested).size).toBe(requested.length)
    vi.spyOn(document, "cookie", "get").mockReturnValue("ct0=csrf")
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: { articleentity_create_draft: { article_entity_results: { result: { rest_id: "123" } } } } })))
    vi.stubGlobal("fetch", fetcher)
    expect(await new XArticleApi(config).createDraft("标题", { blocks: [], entity_map: [] })).toBe("123")
    expect(fetcher.mock.calls[0]![0]).toBe("https://x.com/i/api/graphql/create-id/articleComposerCreateDraftMutation")
    expect(JSON.parse(fetcher.mock.calls[0]![1].body as string)).toEqual({ queryId: "create-id", variables: { title: "标题", content_state: { blocks: [], entity_map: [] } } })
  })
  test("fails closed when an operation can no longer be found", async () => {
    const original = files["editor.js"]!
    files["editor.js"] = ""
    await expect(discoverXApi()).rejects.toThrow("未能读取")
    files["editor.js"] = original
  })
  test("reads only article routes and allows only the public asset paths", () => {
    expect(xWebArticleChunks(routes)).toEqual(["list.js", "loader.js", "edit.js"])
    expect(xPublicScriptUrl(`${base}c759df7521c21.js`)).toBe(true)
    for (const url of ["https://abs.twimg.com/x-web/other/a.js", `${base}../../evil/a.js`, `${base}a.js?x=1`, "https://evil.test/x-web/x-web/assets/a.js"]) expect(xPublicScriptUrl(url)).toBe(false)
  })
})

describe("Post window", () => {
  const input = { taskId: "task-1", account: "fixture_user", text: "第一行\n\n第二行" }
  test("confirms the prefilled textarea and refuses existing content or media", async () => {
    document.body.innerHTML = accountMenu + post()
    expect((await prepareXPostNativeText({ ...input, requested: false })).editorPending).toBe(true)
    document.body.innerHTML = accountMenu + post("第一行\n\n第二行")
    vi.stubGlobal("location", new URL("https://x.com/compose/post?wesight_x_post_task=task-1&text=x"))
    expect((await prepareXPostNativeText({ ...input, requested: true })).editorPending).toBeUndefined()
    document.body.innerHTML = accountMenu + post("别的内容")
    await expect(prepareXPostNativeText({ ...input, requested: false })).rejects.toThrow("已有未发布内容")
    document.body.innerHTML = accountMenu + post("", '<img src="blob:https://x.com/1">')
    await expect(prepareXPostNativeText({ ...input, requested: false })).rejects.toThrow("已有未发布内容")
  })
  test("hands images to the hidden input, counts previews and waits for Post without clicking", async () => {
    document.body.innerHTML = accountMenu + post("第一行")
    const element = document.querySelector<HTMLInputElement>('input[type="file"]')!
    let files: File[] = []
    Object.defineProperty(element, "files", { get: () => files, set: value => { files = value } })
    vi.stubGlobal("DataTransfer", class { files: File[] = []; items = { add: (file: File) => { this.files.push(file) } } })
    element.addEventListener("change", () => {
      document.querySelector("#media")!.innerHTML = files.map((_, i) => `<img src="blob:https://x.com/${i}">`).join("")
      files = []
      setTimeout(() => document.querySelector('[role="dialog"] button:last-of-type')!.removeAttribute("aria-disabled"), 400)
    })
    const click = vi.spyOn(HTMLElement.prototype, "click")
    const images = ["1.png", "2.png"].map(name => new File(["x"], name, { type: "image/png" }))
    expect(await attachXPostNativeImages({ taskId: "task-1", files: images, requireEmptyText: false })).toMatchObject({ uploading: false, reused: false })
    expect(click).not.toHaveBeenCalled()
  })
})
