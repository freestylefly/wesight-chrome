import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { POST_CN_ADAPTERS } from "~platforms/adapters/post-cn"
import { platformDefinition } from "~platforms/catalog"
import { POST_CN_PLATFORMS } from "~platforms/catalog/post-cn"
import { platformFromUrl } from "~platforms/config"
import { createPostCnAdapter, fillControl, fillControlAsync, findAction, hasVisibleLoginModal, isFinalAction, postBody, topicText } from "~platforms/post-cn/common"
import type { PublishTaskV1 } from "~types/protocol"

type PostCnAdapter = ReturnType<typeof createPostCnAdapter>
type Id = (typeof POST_CN_PLATFORMS)[number]["id"]

class TestDataTransfer {
  files: File[] = []
  private data = new Map<string, string>()
  items = { add: (file: File) => this.files.push(file) }
  setData(type: string, value: string) { this.data.set(type, value) }
  getData(type: string) { return this.data.get(type) ?? "" }
}

class TestClipboardEvent extends Event {
  clipboardData: TestDataTransfer | null
  constructor(type: string, init: EventInit & { clipboardData?: TestDataTransfer } = {}) {
    super(type, init)
    this.clipboardData = init.clipboardData ?? null
  }
}

interface Case {
  id: Id
  fixture: string
  /** Expected body text after filling (whitespace removed). */
  body: string
  title: boolean
  warnings: RegExp[]
  sequential?: boolean
  /** Page URL (path + query) the editor runs on. */
  path?: string
}

const BODY = "正文第一段正文第二段"
const CASES: Case[] = [
  { id: "toutiao-post", fixture: "toutiao", body: `${BODY}#AI##世界模型#`, title: false, warnings: [/没有标题栏/] },
  { id: "zhihu-post", fixture: "zhihu", body: BODY, title: true, warnings: [/话题需要在编辑页手动选择/] },
  { id: "bilibili-post", fixture: "bilibili", body: `${BODY}#AI##世界模型#`, title: true, warnings: [] },
  { id: "juejin-post", fixture: "juejin", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/], sequential: true },
  { id: "douyin-post", fixture: "douyin", body: `${BODY}#AI#世界模型`, title: true, warnings: [] },
  { id: "kuaishou-post", fixture: "kuaishou", body: `${BODY}#AI#世界模型`, title: false, warnings: [/没有标题栏/] },
  { id: "xueqiu-post", fixture: "xueqiu", body: `${BODY}#AI##世界模型#`, title: false, warnings: [/没有标题栏/] },
  { id: "douban-post", fixture: "douban", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/], sequential: true },
  { id: "zsxq-post", fixture: "zsxq", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/] },
  { id: "shipinhao-post", fixture: "shipinhao", body: `${BODY}#AI#世界模型`, title: true, warnings: [] },
  { id: "xiaoheihe-post", fixture: "xiaoheihe", body: BODY, title: true, warnings: [/话题需要在编辑页手动选择/] },
  { id: "maimai-post", fixture: "maimai", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/] },
  { id: "dedao-post", fixture: "dedao", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/] },
  { id: "baijiahao-post", fixture: "baijiahao", body: BODY, title: false, warnings: [/没有标题栏/, /话题需要在编辑页手动选择/],
    path: "/builder/rc/edit?type=events" }
]

function task(id: Id, images = 3, extra: Partial<PublishTaskV1> = {}): PublishTaskV1 {
  return {
    protocolVersion: 1,
    taskId: `${id}-fixture`,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    source: { vaultPath: "动态", contentHash: "a".repeat(64) },
    article: {
      title: "测试标题",
      digest: "",
      markdown: "正文第一段\n\n正文第二段",
      html: "<p>正文第一段<br><br>正文第二段</p>",
      coverAssetId: images ? "asset-1" : null,
      tags: ["AI", "世界模型"]
    },
    assets: Array.from({ length: images }, (_, index) => ({
      id: `asset-${index + 1}`,
      fileName: `image-${index + 1}.png`,
      mimeType: "image/png",
      size: 3,
      sha256: String(index + 1).repeat(64).slice(0, 64)
    })),
    targets: [id],
    behavior: { finalAction: "manual", groupTabs: true },
    ...extra
  }
}

let selectedFiles: string[] = []
let publishClicks = 0

/** Simulates the platform: buttons reveal panels, file inputs render remote thumbnails. */
function load(fixture: string): void {
  document.documentElement.innerHTML = readFileSync(resolve(process.cwd(), "tests/fixtures/post-cn", `${fixture}.html`), "utf8")
  selectedFiles = []
  publishClicks = 0
  for (const element of document.querySelectorAll<HTMLElement>("[data-reveals]:not(input)")) {
    element.addEventListener("click", () => document.querySelector<HTMLElement>(element.dataset.reveals!)?.removeAttribute("hidden"))
  }
  for (const input of document.querySelectorAll<HTMLInputElement>("input[type='file']")) {
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    input.addEventListener("change", () => {
      const previews = input.parentElement!.querySelector(".previews")!
      for (const file of Array.from(input.files ?? [])) {
        selectedFiles.push(file.name)
        const image = document.createElement("img")
        image.src = `https://cdn.test/${file.name}`
        previews.appendChild(image)
      }
      if (input.dataset.reveals) document.querySelector<HTMLElement>(input.dataset.reveals)?.removeAttribute("hidden")
    })
  }
  for (const button of document.querySelectorAll<HTMLElement>(".publish")) button.addEventListener("click", () => { publishClicks += 1 })
}

function text(element: Element | null): string {
  if (!element) return ""
  const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? ""
  return value.replace(/\s+/g, "")
}

beforeEach(() => {
  vi.stubGlobal("DataTransfer", TestDataTransfer)
  vi.stubGlobal("ClipboardEvent", TestClipboardEvent)
  history.replaceState({}, "", "/")
})

afterEach(() => {
  Object.values(POST_CN_ADAPTERS).forEach(adapter => adapter.dispose())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("国内动态 catalog", () => {
  test("every entry is optional beta with brand, media and an editor URL that routes back to it", () => {
    for (const entry of POST_CN_PLATFORMS) {
      expect(entry.permission).toBe("optional")
      expect(entry.stage).toBe("beta")
      expect(entry.brand.glyph).toBeTruthy()
      expect(entry.media.images).toBeGreaterThan(0)
      expect(platformFromUrl(entry.editorUrl)).toBe(entry.id)
    }
  })

  test("shared hosts keep the core platform as fallback and share its account", () => {
    expect(platformFromUrl("https://www.zhihu.com/question/1")).toBe("zhihu")
    expect(platformFromUrl("https://mp.toutiao.com/profile_v4/graphic/publish")).toBe("toutiao")
    expect(platformFromUrl("https://juejin.cn/editor/drafts/new?v=2")).toBe("juejin")
    expect(platformDefinition("zhihu-post").accountKey).toBe("zhihu")
    expect(platformDefinition("toutiao-post").accountKey).toBe("toutiao")
    expect(platformDefinition("juejin-post").accountKey).toBe("juejin")
    expect(platformDefinition("bilibili-post").accountKey).toBe("bilibili")
  })

  test("query-routed entries only claim their own editor routes", () => {
    expect(platformFromUrl("https://baijiahao.baidu.com/builder/rc/edit?type=events")).toBe("baijiahao-post")
    expect(platformFromUrl("https://baijiahao.baidu.com/builder/rc/edit?type=news")).toBe("baijiahao-article")
    expect(platformFromUrl("https://cp.kuaishou.com/article/publish/video?tabType=2")).toBe("kuaishou-post")
    // kuaishou-video will be the host fallback; the post pattern itself must not claim other tabs.
    const kuaishou = new RegExp(platformDefinition("kuaishou-post").paths![0]!)
    expect(kuaishou.test("/article/publish/video?tabType=1")).toBe(false)
    expect(kuaishou.test("/article/publish/video")).toBe(false)
  })

  test("image-text platforms that reject text-only posts declare requiresMedia", () => {
    const required = POST_CN_PLATFORMS.filter(entry => "requiresMedia" in entry.media && entry.media.requiresMedia).map(entry => entry.id).sort()
    expect(required).toEqual(["douyin-post", "kuaishou-post", "shipinhao-post"])
  })
})

describe.each(CASES)("$id adapter", testCase => {
  const adapter = POST_CN_ADAPTERS[testCase.id] as PostCnAdapter

  test("fills body, title and images in order without publishing", async () => {
    load(testCase.fixture)
    if (testCase.path) history.replaceState({}, "", testCase.path)
    const complete = vi.fn()
    const result = await adapter.prepareDraft({
      task: task(testCase.id),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })

    expect(text(document.querySelector("[data-testid='editor']"))).toBe(testCase.body)
    if (testCase.title) expect((document.querySelector<HTMLInputElement>("[data-testid='title']"))?.value).toBe("测试标题")
    expect(selectedFiles).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(result.warnings).toHaveLength(testCase.warnings.length)
    for (const pattern of testCase.warnings) expect(result.warnings.some(warning => pattern.test(warning)), String(pattern)).toBe(true)
    expect(publishClicks).toBe(0)
    if (testCase.sequential) expect(document.querySelector<HTMLInputElement>("input[type='file']")?.multiple).toBe(false)
  })

  test("reports the login wall instead of filling", async () => {
    document.documentElement.innerHTML = "<body><main><h2>扫码登录</h2><p>使用账号登录 登录百家号 验证码登录 密码登录 手机号登录 短信登录/注册 登录得到 登录脉脉 扫描二维码登录 微信扫码登录 登录掘金 登录知乎 登录豆瓣</p><button class='publish'>发布</button></main></body>"
    const account = await adapter.detectAccount()
    expect(account.loggedIn).toBe(false)
    expect(account.message).toMatch(/^请先登录/)
    await expect(adapter.prepareDraft({ task: task(testCase.id), getAssetData: async () => "" })).rejects.toThrow(/请先登录/)
  })
})

describe("国内动态 shared behaviour", () => {
  test("logged-in pages detect as signed in", async () => {
    load("toutiao")
    await expect(POST_CN_ADAPTERS["toutiao-post"].detectAccount()).resolves.toEqual({ loggedIn: true })
  })

  test("rejects video tasks for image-text platforms", async () => {
    load("bilibili")
    const video = { id: "video-1", fileName: "clip.mp4", mimeType: "video/mp4", size: 3, sha256: "v".repeat(64) }
    await expect(POST_CN_ADAPTERS["bilibili-post"].prepareDraft({
      task: task("bilibili-post", 0, { assets: [video], media: { videoAssetId: "video-1" } }),
      getAssetData: async () => "data:video/mp4;base64,AQID"
    })).rejects.toThrow(/不支持同步视频/)
  })

  test("image-text platforms that need images refuse text-only posts", async () => {
    load("douyin")
    await expect(POST_CN_ADAPTERS["douyin-post"].prepareDraft({
      task: task("douyin-post", 0),
      getAssetData: async () => ""
    })).rejects.toThrow(/至少需要一张图片/)
  })

  test("text-only posts work and leave the publish button alone", async () => {
    load("toutiao")
    const result = await POST_CN_ADAPTERS["toutiao-post"].prepareDraft({
      task: task("toutiao-post", 0, { article: { ...task("toutiao-post").article, title: "动态", tags: [] } }),
      getAssetData: async () => ""
    })
    expect(result.warnings).toEqual([])
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(BODY)
    expect(selectedFiles).toEqual([])
    expect(publishClicks).toBe(0)
  })

  test("surfaces a platform upload failure", async () => {
    load("xiaoheihe")
    const input = document.querySelector<HTMLInputElement>("input[type='file']")!
    input.addEventListener("change", () => {
      const alert = document.createElement("div")
      alert.setAttribute("role", "alert")
      alert.textContent = "图片上传失败，请重试"
      input.parentElement!.appendChild(alert)
    })
    const fail = vi.fn()
    await expect(POST_CN_ADAPTERS["xiaoheihe-post"].prepareDraft({
      task: task("xiaoheihe-post", 1),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete: vi.fn(), fail }
    })).rejects.toThrow(/图片上传失败/)
    expect(fail).toHaveBeenCalledTimes(1)
    expect(publishClicks).toBe(0)
  })

  test("never resolves a final publish control as a composer action", () => {
    document.body.innerHTML = "<button>发布</button><button>发广播</button><div role='tablist'><div role='tab'>发布图文</div></div>"
    const [publish, broadcast] = Array.from(document.querySelectorAll("button"))
    expect(isFinalAction(publish!)).toBe(true)
    expect(isFinalAction(broadcast!)).toBe(true)
    expect(findAction(["发布", "发广播"])).toBeNull()
    expect(findAction(["发布图文"])?.getAttribute("role")).toBe("tab")
  })

  test("body and topic helpers", () => {
    expect(postBody("开头\n\n![图](wesight-asset://a)\n\n结尾")).toBe("开头\n\n结尾")
    expect(topicText(["#AI#", " ", "模型"], "hash-pair")).toBe("#AI# #模型#")
    expect(topicText(["AI"], "hash")).toBe("#AI")
    expect(topicText(["AI"], "none")).toBe("")
  })

  test("fillControl replaces existing auto-restored draft content without duplicating", () => {
    document.body.innerHTML = `<div contenteditable="true"><p>旧草稿第一段</p><img src="https://cdn.test/stale.png"></div>`
    const editor = document.querySelector<HTMLElement>("[contenteditable='true']")!
    fillControl(editor, "全新正文")
    expect(text(editor)).toBe("全新正文")
    expect(editor.querySelector("img")).toBeNull()

    // Editor with a paste listener (like ProseMirror) also replaces cleanly instead of appending.
    editor.innerHTML = "<p>自动恢复的旧内容</p>"
    editor.addEventListener("paste", event => {
      const clipboard = (event as unknown as TestClipboardEvent).clipboardData
      const plain = clipboard?.getData("text/plain") ?? ""
      editor.appendChild(document.createTextNode(plain))
    })
    fillControl(editor, "替换后的正文")
    expect(text(editor)).toBe("替换后的正文")
  })

  test("detects visible login modal overlaying a visible editor (e.g. xiaoheihe-post)", async () => {
    load("xiaoheihe")
    const modal = document.createElement("div")
    modal.className = "login-modal-wrap"
    modal.innerHTML = "<h3>登录/注册</h3><p>手机号登录 验证码登录</p>"
    document.body.appendChild(modal)

    const adapter = POST_CN_ADAPTERS["xiaoheihe-post"]
    expect(hasVisibleLoginModal(undefined, document.querySelector("[data-testid='editor']"))).toBe(true)
    await expect(adapter.detectAccount()).resolves.toMatchObject({ loggedIn: false })
    await expect(adapter.prepareDraft({
      task: task("xiaoheihe-post", 0),
      getAssetData: async () => ""
    })).rejects.toThrow(/请先登录/)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe("")

    // Hidden modal (display:none or opacity:0) must not false-positive.
    modal.style.opacity = "0"
    await expect(adapter.detectAccount()).resolves.toEqual({ loggedIn: true })
  })

  test("detects fixed-position login overlay without modal class names", () => {
    load("xiaoheihe")
    const overlay = document.createElement("div")
    overlay.style.position = "fixed"
    overlay.innerHTML = "<div>扫码登录</div>"
    document.body.appendChild(overlay)
    expect(hasVisibleLoginModal(undefined, document.querySelector("[data-testid='editor']"))).toBe(true)
  })

  test("uploads images via DragEvent drop zone (multi-file and single-file fallback)", async () => {
    document.body.innerHTML = `
      <main>
        <div contenteditable="true" data-testid="editor"></div>
        <div class="drop-area">点击上传 或直接将图片文件拖入此区域</div>
        <div class="previews"></div>
      </main>
    `
    const dropArea = document.querySelector<HTMLElement>(".drop-area")!
    const previews = document.querySelector<HTMLElement>(".previews")!
    const droppedEvents: string[] = []
    const droppedNames: string[] = []
    for (const type of ["dragenter", "dragover", "drop"]) {
      dropArea.addEventListener(type, event => {
        droppedEvents.push(type)
        if (type !== "drop") return
        const dt = (event as DragEvent).dataTransfer
        for (const file of Array.from(dt?.files ?? [])) {
          droppedNames.push(file.name)
          const img = document.createElement("img")
          img.src = `https://cdn.test/${file.name}`
          previews.appendChild(img)
        }
      })
    }

    const adapter = createPostCnAdapter({
      id: "douyin-post",
      name: "测试图文",
      site: "测试站点",
      editor: ["[data-testid='editor']"],
      dropZone: [".drop-area"],
      topics: "none"
    })
    const complete = vi.fn()
    const result = await adapter.prepareDraft({
      task: task("douyin-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(droppedEvents).toEqual(["dragenter", "dragover", "drop"])
    expect(droppedNames).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(result.warnings.some(w => /未能确认|未找到/.test(w))).toBe(false)
  })

  test("clicks imageTriggers to reveal lazy file input and pierces Shadow DOM inputs", async () => {
    document.body.innerHTML = `
      <main>
        <div contenteditable="true" data-testid="editor"></div>
        <button type="button" class="img-trigger">图片</button>
        <div class="shadow-host"></div>
        <div class="previews"></div>
      </main>
    `
    const trigger = document.querySelector<HTMLElement>(".img-trigger")!
    const host = document.querySelector<HTMLElement>(".shadow-host")!
    const previews = document.querySelector<HTMLElement>(".previews")!
    const uploaded: string[] = []

    trigger.addEventListener("click", () => {
      const shadow = host.attachShadow({ mode: "open" })
      const wrap = document.createElement("div")
      const input = document.createElement("input")
      input.type = "file"
      input.accept = "image/*"
      input.multiple = true
      Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
      input.addEventListener("change", () => {
        for (const file of Array.from(input.files ?? [])) {
          uploaded.push(file.name)
          const img = document.createElement("img")
          img.src = `https://cdn.test/${file.name}`
          previews.appendChild(img)
        }
      })
      wrap.appendChild(input)
      shadow.appendChild(wrap)
    })

    const adapter = createPostCnAdapter({
      id: "zhihu-post",
      name: "测试触发",
      site: "测试站点",
      editor: ["[data-testid='editor']"],
      imageInput: ["input[type='file'][accept*='image']"],
      imageTriggers: [".img-trigger"],
      topics: "none"
    })
    const complete = vi.fn()
    await adapter.prepareDraft({
      task: task("zhihu-post", 2),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(uploaded).toEqual(["image-1.png", "image-2.png"])
    expect(complete).toHaveBeenCalledTimes(2)
  })

  test("switchMode skips clicking mode tab when imagesFirst already has a hidden file input inside a visible wrapper", async () => {
    document.body.innerHTML = `
      <main>
        <section class="upload">
          <input type="file" accept="image/*" multiple style="display: none" data-reveals=".form">
          <div class="previews"></div>
        </section>
        <section class="form" hidden>
          <div id="work-description-edit" contenteditable="true" data-testid="editor"></div>
        </section>
      </main>
    `
    const input = document.querySelector<HTMLInputElement>("input[type='file']")!
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    input.addEventListener("change", () => {
      const previews = document.querySelector(".previews")!
      for (const file of Array.from(input.files ?? [])) {
        const img = document.createElement("img")
        img.src = `https://cdn.test/${file.name}`
        previews.appendChild(img)
      }
      document.querySelector<HTMLElement>(".form")?.removeAttribute("hidden")
    })

    const adapter = POST_CN_ADAPTERS["kuaishou-post"]
    const complete = vi.fn()
    await adapter.prepareDraft({
      task: task("kuaishou-post", 2),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(complete).toHaveBeenCalledTimes(2)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI#世界模型`)
  })

  test("kuaishou-post skips video input, selects hidden image input on tabType=2, and tracks new previews across view transition", async () => {
    document.body.innerHTML = `
      <main>
        <div class="ant-tabs-tab ant-tabs-tab-active"><div role="tab" class="ant-tabs-tab-btn">上传图文</div></div>
        <section class="upload-view">
          <img src="https://cdn.test/upload-banner-1.png">
          <img src="https://cdn.test/upload-banner-2.png">
          <input type="file" accept="video/*,.mp4" style="display: none">
          <div>点击上传图片<input type="file" accept="image/png, image/jpg, image/jpeg, image/webp" multiple style="display: none"></div>
        </section>
      </main>
    `
    const inputs = document.querySelectorAll<HTMLInputElement>("input[type='file']")
    const videoInput = inputs[0]!
    const imageInput = inputs[1]!
    const videoSpy = vi.fn()
    videoInput.addEventListener("change", videoSpy)
    Object.defineProperty(imageInput, "files", { configurable: true, writable: true, value: null })
    imageInput.addEventListener("change", () => {
      const files = Array.from(imageInput.files ?? [])
      // Simulate SPA replacing upload view (unmounting 2 banner images) with editor view + 3 thumbnails.
      document.querySelector(".upload-view")?.remove()
      const editorView = document.createElement("section")
      editorView.innerHTML = `<div class="previews"></div><div id="work-description-edit" contenteditable="true" data-testid="editor"></div>`
      const previews = editorView.querySelector(".previews")!
      for (const file of files) {
        const img = document.createElement("img")
        img.src = `blob:https://cp.kuaishou.com/${file.name}`
        previews.appendChild(img)
      }
      document.querySelector("main")!.appendChild(editorView)
    })

    const complete = vi.fn()
    const result = await POST_CN_ADAPTERS["kuaishou-post"].prepareDraft({
      task: task("kuaishou-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(videoSpy).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledTimes(3)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI#世界模型`)
    expect(result.warnings.some(w => /未能确认/.test(w))).toBe(false)
  })

  test("xueqiu-post routes both www.xueqiu.com and xueqiu.com, dismisses beginner guide, and uses inline lite-editor with empty-accept file input", async () => {
    expect(platformFromUrl("https://www.xueqiu.com/")).toBe("xueqiu-post")
    expect(platformFromUrl("https://xueqiu.com/")).toBe("xueqiu-post")
    document.body.innerHTML = `
      <main>
        <div class="modal modal__beginner__guide"><span class="close_wrap">跳过</span></div>
        <div class="unrelated"><input type="file" accept="image/*"></div>
        <div class="lite-editor editor--paste editor--storage">
          <div class="lite-editor__textarea post_status">
            <div class="fake-placeholder">发表你的观点...</div>
            <div class="medium-editor-element" contenteditable="true" hidden data-testid="editor"></div>
          </div>
          <div class="js-hidden" style="display: none"><input type="file" accept="" multiple></div>
          <div class="previews"></div>
          <button type="button" class="publish">发布</button>
        </div>
      </main>
    `
    let guideDismissed = false
    document.querySelector<HTMLElement>(".modal__beginner__guide .close_wrap")!.addEventListener("click", () => {
      guideDismissed = true
      document.querySelector<HTMLElement>(".modal__beginner__guide")!.hidden = true
    })
    document.querySelector<HTMLElement>(".fake-placeholder")!.addEventListener("click", () => {
      document.querySelector<HTMLElement>(".fake-placeholder")!.hidden = true
      document.querySelector<HTMLElement>(".medium-editor-element")!.hidden = false
    })
    const unrelatedSpy = vi.fn()
    document.querySelector<HTMLInputElement>(".unrelated input")!.addEventListener("change", unrelatedSpy)
    const liteInput = document.querySelector<HTMLInputElement>(".lite-editor .js-hidden input[type='file']")!
    Object.defineProperty(liteInput, "files", { configurable: true, writable: true, value: null })
    const uploaded: string[] = []
    liteInput.addEventListener("change", () => {
      const previews = document.querySelector(".lite-editor .previews")!
      for (const file of Array.from(liteInput.files ?? [])) {
        uploaded.push(file.name)
        const img = document.createElement("img")
        img.src = `https://xqimg.imedao.com/${file.name}`
        previews.appendChild(img)
      }
    })

    const complete = vi.fn()
    await POST_CN_ADAPTERS["xueqiu-post"].prepareDraft({
      task: task("xueqiu-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(guideDismissed).toBe(true)
    expect(unrelatedSpy).not.toHaveBeenCalled()
    expect(uploaded).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI##世界模型#`)
  })

  test("douyin-post drops all 3 images onto phone-screen dropzone when no static file input exists and detects background-image previews", async () => {
    document.body.innerHTML = `
      <main>
        <section class="left-editor">
          <input placeholder="添加作品标题" data-testid="title">
          <div class="zone-container" contenteditable="true" data-testid="editor"></div>
        </section>
        <section class="phone-screen-emLY2d">
          <div class="container-bTpjqe">
            <div class="container-IRuUu2">点击上传或直接将图片文件拖入此区域</div>
          </div>
          <div class="thumbs"></div>
        </section>
      </main>
    `
    const dropTarget = document.querySelector<HTMLElement>(".container-IRuUu2")!
    const thumbs = document.querySelector<HTMLElement>(".thumbs")!
    const dropped: string[] = []
    dropTarget.addEventListener("drop", event => {
      const dt = (event as DragEvent).dataTransfer
      for (const file of Array.from(dt?.files ?? [])) {
        dropped.push(file.name)
        const tile = document.createElement("div")
        tile.style.backgroundImage = `url("https://p3-sign.douyinpic.com/${file.name}")`
        thumbs.appendChild(tile)
      }
    })

    const complete = vi.fn()
    const result = await POST_CN_ADAPTERS["douyin-post"].prepareDraft({
      task: task("douyin-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(dropped).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect((document.querySelector<HTMLInputElement>("[data-testid='title']"))?.value).toBe("测试标题")
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI#世界模型`)
    expect(result.warnings).toEqual([])
  })

  test("zhihu-post detects previews rendered outside .InputLike.Editable and supports .Dropzone.Editable-content drop", async () => {
    document.body.innerHTML = `
      <main>
        <article><img src="https://pic.zhihu.test/feed.jpg"></article>
        <div class="pin-composer">
          <textarea placeholder="标题" data-testid="title"></textarea>
          <div class="InputLike Editable">
            <div class="Dropzone Editable-content">
              <div class="public-DraftEditor-content" contenteditable="true" data-testid="editor"></div>
            </div>
            <input type="file" accept="image/webp,image/jpg,image/jpeg,image/png" multiple style="display: none">
          </div>
          <div class="PinEditor-imageList"></div>
        </div>
      </main>
    `
    const input = document.querySelector<HTMLInputElement>(".InputLike.Editable input[type='file']")!
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    const uploaded: string[] = []
    input.addEventListener("change", () => {
      const list = document.querySelector(".PinEditor-imageList")!
      for (const file of Array.from(input.files ?? [])) {
        uploaded.push(file.name)
        const img = document.createElement("img")
        img.src = `https://picx.zhimg.com/${file.name}`
        list.appendChild(img)
      }
    })
    const complete = vi.fn()
    await POST_CN_ADAPTERS["zhihu-post"].prepareDraft({
      task: task("zhihu-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(uploaded).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect((document.querySelector<HTMLTextAreaElement>("[data-testid='title']"))?.value).toBe("测试标题")
  })

  test("bilibili-post uploads all 3 images via drop onto .bili-rich-textarea__inner with background-image previews", async () => {
    document.body.innerHTML = `
      <main>
        <div class="bili-dyn-publishing">
          <input placeholder="好的标题更容易获得支持" data-testid="title">
          <div class="bili-rich-textarea__inner" contenteditable="true" data-testid="editor"></div>
          <div class="bili-pics-uploader"></div>
        </div>
      </main>
    `
    const editor = document.querySelector<HTMLElement>(".bili-rich-textarea__inner")!
    const uploader = document.querySelector<HTMLElement>(".bili-pics-uploader")!
    const dropped: string[] = []
    editor.addEventListener("drop", event => {
      for (const file of Array.from((event as DragEvent).dataTransfer?.files ?? [])) {
        dropped.push(file.name)
        const tile = document.createElement("div")
        tile.style.backgroundImage = `url("https://i0.hdslb.com/bfs/${file.name}")`
        uploader.appendChild(tile)
      }
    })
    const complete = vi.fn()
    const result = await POST_CN_ADAPTERS["bilibili-post"].prepareDraft({
      task: task("bilibili-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(dropped).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(result.warnings).toEqual([])
  })

  test("toutiao-post clears auto-restored ProseMirror draft and detects background-image tiles in .upload-box", async () => {
    document.body.innerHTML = `
      <main>
        <div class="ProseMirror" contenteditable="true" data-testid="editor"><p>自动恢复的旧草稿</p></div>
        <div class="upload-box">
          <div class="old-tile" style="background-image: url('https://p3.toutiaoimg.com/old.png')"></div>
        </div>
      </main>
    `
    const editor = document.querySelector<HTMLElement>(".ProseMirror")!
    const uploadBox = document.querySelector<HTMLElement>(".upload-box")!
    const dropped: string[] = []
    editor.addEventListener("drop", event => {
      for (const file of Array.from((event as DragEvent).dataTransfer?.files ?? [])) {
        dropped.push(file.name)
        const tile = document.createElement("div")
        tile.style.backgroundImage = `url("https://p3.toutiaoimg.com/${file.name}")`
        uploadBox.appendChild(tile)
      }
    })
    const complete = vi.fn()
    const result = await POST_CN_ADAPTERS["toutiao-post"].prepareDraft({
      task: task("toutiao-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(text(editor)).toBe(`${BODY}#AI##世界模型#`)
    expect(dropped).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(result.warnings.some(w => /未找到|未能确认/.test(w))).toBe(false)
  })

  test("fillControlAsync clears Slate/Vue-style contenteditable via cut/beforeinput and waits for async defaultPrevented paste without duplicating", async () => {
    document.body.innerHTML = `<div contenteditable="true"><p>上次自动恢复的草稿</p></div>`
    const editor = document.querySelector<HTMLElement>("[contenteditable='true']")!
    let sawSelectionChange = false
    document.addEventListener("selectionchange", () => { sawSelectionChange = true })
    editor.addEventListener("cut", event => {
      event.preventDefault()
      editor.innerHTML = ""
    })
    editor.addEventListener("paste", event => {
      event.preventDefault()
      const plain = (event as unknown as TestClipboardEvent).clipboardData?.getData("text/plain") ?? ""
      window.setTimeout(() => {
        editor.textContent = (editor.textContent ?? "") + plain
      }, 100)
    })

    await fillControlAsync(editor, "这是全新的单份正文内容")
    expect(sawSelectionChange).toBe(true)
    expect(text(editor)).toBe("这是全新的单份正文内容")
  })

  test("switchMode waits for slow SPA mount and skips tab click once hidden image input mounts", async () => {
    document.body.innerHTML = `<main></main>`
    window.setTimeout(() => {
      const main = document.querySelector("main")!
      main.innerHTML = `
        <section class="upload-view">
          <div>点击上传图片<input type="file" accept="image/png, image/jpeg" multiple style="display: none"></div>
        </section>
      `
      const input = main.querySelector<HTMLInputElement>("input[type='file']")!
      Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
      input.addEventListener("change", () => {
        const files = Array.from(input.files ?? [])
        main.innerHTML = `<div class="previews"></div><div id="work-description-edit" contenteditable="true" data-testid="editor"></div>`
        const previews = main.querySelector(".previews")!
        for (const file of files) {
          const img = document.createElement("img")
          img.src = `blob:https://cp.kuaishou.com/${file.name}`
          previews.appendChild(img)
        }
      })
    }, 350)

    const complete = vi.fn()
    await POST_CN_ADAPTERS["kuaishou-post"].prepareDraft({
      task: task("kuaishou-post", 2),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(complete).toHaveBeenCalledTimes(2)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI#世界模型`)
  })

  test("xiaoheihe-post catches async classless login modal appearing after editor mounts before filling", async () => {
    load("xiaoheihe")
    window.setTimeout(() => {
      const wrapper = document.createElement("div")
      wrapper.innerHTML = `<div class="hb-box"><h3>登录 / 注册</h3><span>验证码登录</span><span>密码登录</span><span>扫码快捷登录</span></div>`
      document.body.appendChild(wrapper)
    }, 350)

    await expect(POST_CN_ADAPTERS["xiaoheihe-post"].prepareDraft({
      task: task("xiaoheihe-post", 0),
      getAssetData: async () => ""
    })).rejects.toThrow(/请先登录/)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe("")
  })

  test("kuaishou-post prefers DragEvent drop on _dragger-container over unresponsive hidden file input", async () => {
    document.body.innerHTML = `
      <main>
        <div class="ant-tabs-tab ant-tabs-tab-active"><div role="tab" class="ant-tabs-tab-btn">上传图文</div></div>
        <section class="upload-view">
          <div class="_dragger-container_ysbff_19">
            拖拽图片到此或点击上传
            <input type="file" accept="image/png, image/jpg, image/jpeg, image/webp" multiple style="display: none">
          </div>
        </section>
      </main>
    `
    const dragger = document.querySelector<HTMLElement>("[class*='dragger-container']")!
    const dropped: string[] = []
    dragger.addEventListener("drop", event => {
      const files = Array.from((event as DragEvent).dataTransfer?.files ?? [])
      document.querySelector(".upload-view")?.remove()
      const editorView = document.createElement("section")
      editorView.innerHTML = `<div class="previews"></div><div id="work-description-edit" contenteditable="true" data-testid="editor"></div>`
      const previews = editorView.querySelector(".previews")!
      for (const file of files) {
        dropped.push(file.name)
        const img = document.createElement("img")
        img.src = `blob:https://cp.kuaishou.com/${file.name}`
        previews.appendChild(img)
      }
      document.querySelector("main")!.appendChild(editorView)
    })

    const complete = vi.fn()
    const result = await POST_CN_ADAPTERS["kuaishou-post"].prepareDraft({
      task: task("kuaishou-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(dropped).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(`${BODY}#AI#世界模型`)
    expect(result.warnings.some(w => /未能确认/.test(w))).toBe(false)
  })

  test("dedao-post fills inline .editor-content.rich-editor and uploads via hidden .pc-multi-file-upload__input", async () => {
    document.body.innerHTML = `
      <main>
        <div class="composer">
          <div class="editor-content rich-editor" contenteditable="true" data-testid="editor"></div>
          <div class="pc-multi-file-upload">
            <input class="pc-multi-file-upload__input" type="file" accept="image/*" multiple style="display: none">
          </div>
          <div class="previews"></div>
        </div>
      </main>
    `
    const input = document.querySelector<HTMLInputElement>("input.pc-multi-file-upload__input")!
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    const uploaded: string[] = []
    input.addEventListener("change", () => {
      const previews = document.querySelector(".previews")!
      for (const file of Array.from(input.files ?? [])) {
        uploaded.push(file.name)
        const img = document.createElement("img")
        img.src = `https://piccdn.igetget.com/${file.name}`
        previews.appendChild(img)
      }
    })

    const complete = vi.fn()
    await POST_CN_ADAPTERS["dedao-post"].prepareDraft({
      task: task("dedao-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(BODY)
    expect(uploaded).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
  })

  test("maimai-post fills div.peer contenteditable and sequentially uploads across remounted single-file image inputs while ignoring video input", async () => {
    document.body.innerHTML = `
      <main>
        <div class="composer">
          <div class="peer" contenteditable="true" data-testid="editor"></div>
          <input type="file" accept="video/mp4">
          <div class="img-slot"><input type="file" accept="image/*"></div>
          <div class="previews"></div>
        </div>
      </main>
    `
    const videoSpy = vi.fn()
    document.querySelector<HTMLInputElement>("input[accept='video/mp4']")!.addEventListener("change", videoSpy)
    const uploaded: string[] = []
    const bindImageInput = (input: HTMLInputElement) => {
      Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
      input.addEventListener("change", () => {
        const previews = document.querySelector(".previews")!
        for (const file of Array.from(input.files ?? [])) {
          uploaded.push(file.name)
          const img = document.createElement("img")
          img.src = `https://i9.taou.com/${file.name}`
          previews.appendChild(img)
        }
        // Simulate React remounting a fresh input[type=file] after each single-file upload.
        const slot = document.querySelector(".img-slot")!
        slot.innerHTML = `<input type="file" accept="image/*">`
        bindImageInput(slot.querySelector("input")!)
      })
    }
    bindImageInput(document.querySelector<HTMLInputElement>(".img-slot input")!)

    const complete = vi.fn()
    await POST_CN_ADAPTERS["maimai-post"].prepareDraft({
      task: task("maimai-post", 3),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, fail: vi.fn() }
    })
    expect(videoSpy).not.toHaveBeenCalled()
    expect(text(document.querySelector("[data-testid='editor']"))).toBe(BODY)
    expect(uploaded).toEqual(["image-1.png", "image-2.png", "image-3.png"])
    expect(complete).toHaveBeenCalledTimes(3)
  })

  test("douban-post detects logged-out accounts.douban.com login iframe", async () => {
    document.body.innerHTML = `<main><iframe src="https://accounts.douban.com/passport/login_popup"></iframe></main>`
    await expect(POST_CN_ADAPTERS["douban-post"].detectAccount()).resolves.toMatchObject({ loggedIn: false })
    await expect(POST_CN_ADAPTERS["douban-post"].prepareDraft({
      task: task("douban-post", 0),
      getAssetData: async () => ""
    })).rejects.toThrow(/请先登录豆瓣/)
  })
})
