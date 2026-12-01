import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { ARTICLE_TECH_ADAPTERS } from "~platforms/adapters/article-tech"
import { FINAL_ACTION_PATTERN, findActionByText } from "~platforms/article-tech/editor"
import { oschinaEditorRoute } from "~platforms/article-tech/oschina"
import { createTechArticleAdapter, setArticleTechTimings, type ArticleTechPlatformId } from "~platforms/article-tech/site"
import { ARTICLE_TECH_PLATFORMS } from "~platforms/catalog/article-tech"
import type { PublishAssetV1, PublishTaskV1 } from "~types/protocol"

const fixture = (id: string) => readFileSync(resolve(process.cwd(), "tests", "fixtures", "article-tech", `${id}.html`), "utf8")

const TITLE = "技术社区批次验收文章"

function makeTask(id: ArticleTechPlatformId, title = TITLE): PublishTaskV1 {
  const assets: PublishAssetV1[] = [1, 2].map(index => ({
    id: String(index).repeat(64),
    fileName: index === 1 ? "正文图片-1.png" : "封面.png",
    mimeType: "image/png",
    size: 3,
    sha256: String(index).repeat(64)
  }))
  const createdAt = Date.now()
  return {
    protocolVersion: 1,
    taskId: `article-tech-${id}`,
    createdAt: new Date(createdAt).toISOString(),
    expiresAt: new Date(createdAt + 600_000).toISOString(),
    source: { vaultPath: "验收文章.md", contentHash: "a".repeat(64) },
    article: {
      title,
      digest: "这是一段摘要",
      markdown: ["## 小标题", "", "> 引用", "", "- 列表", "", "```ts", "const ready = true", "```", "", `![示意图](wesight-asset://${"1".repeat(64)})`].join("\n"),
      html: `<h2>小标题</h2><blockquote>引用</blockquote><ul><li>列表</li></ul><pre><code>const ready = true</code></pre><p><img src="wesight-asset://${"1".repeat(64)}"></p>`,
      coverAssetId: "2".repeat(64),
      tags: ["AI", "前端"],
      original: true
    },
    assets,
    targets: [id],
    behavior: { finalAction: "manual", groupTabs: true }
  }
}

class TestDataTransfer {
  files: File[] = []
  private readonly values = new Map<string, string>()
  items = { add: (file: File) => this.files.push(file) }
  setData(type: string, value: string) { this.values.set(type, value) }
  getData(type: string) { return this.values.get(type) ?? "" }
}

class TestClipboardEvent extends Event {
  readonly clipboardData: TestDataTransfer | null
  constructor(type: string, init: EventInit & { clipboardData?: TestDataTransfer } = {}) {
    super(type, init)
    this.clipboardData = init.clipboardData ?? null
  }
}

/** Stands in for the editors' own paste handling: CodeMirror 5/6 insert pasted plain text. */
function wireEditors(): void {
  for (const textarea of Array.from(document.querySelectorAll<HTMLTextAreaElement>(".CodeMirror textarea"))) {
    if (textarea.dataset.wired) continue
    textarea.dataset.wired = "1"
    textarea.addEventListener("paste", event => {
      const text = (event as unknown as TestClipboardEvent).clipboardData?.getData("text/plain") ?? ""
      textarea.closest(".CodeMirror")!.querySelector(".CodeMirror-code")!.textContent = text
      event.preventDefault()
    })
  }
  for (const content of Array.from(document.querySelectorAll<HTMLElement>(".cm-content"))) {
    if (content.dataset.wired) continue
    content.dataset.wired = "1"
    content.addEventListener("paste", event => {
      content.textContent = (event as unknown as TestClipboardEvent).clipboardData?.getData("text/plain") ?? ""
      event.preventDefault()
    })
  }
  for (const frame of Array.from(document.querySelectorAll("iframe"))) {
    frame.contentDocument?.body.setAttribute("contenteditable", "true")
  }
}

function insertTemplate(templateId: string, target: Element): void {
  const template = document.querySelector<HTMLTemplateElement>(`#${templateId}`)!
  target.appendChild(template.content.cloneNode(true))
  wireEditors()
}

interface Case {
  id: ArticleTechPlatformId
  mode: "markdown" | "rich"
  path?: string
  title: () => string
  body: () => string
  setup?: () => void
  tagsFilled?: boolean
}

const frameBody = (selector: string) => document.querySelector<HTMLIFrameElement>(selector)!.contentDocument!.body

const CASES: Case[] = [
  {
    id: "cnblogs-article", mode: "markdown", tagsFilled: true,
    title: () => document.querySelector<HTMLInputElement>("#post-title")!.value,
    body: () => document.querySelector<HTMLTextAreaElement>("#md-editor")!.value
  },
  {
    id: "51cto-article", mode: "markdown",
    title: () => document.querySelector<HTMLInputElement>("input[placeholder*='标题']")!.value,
    body: () => document.querySelector(".CodeMirror-code")!.textContent ?? ""
  },
  {
    id: "infoq-article", mode: "rich",
    title: () => document.querySelector<HTMLTextAreaElement>("textarea[placeholder*='标题']")!.value,
    body: () => document.querySelector(".ProseMirror")!.innerHTML,
    setup: () => document.querySelector(".new-draft")!.addEventListener("click", () => insertTemplate("infoq-editor", document.body))
  },
  {
    id: "segmentfault-article", mode: "markdown",
    title: () => document.querySelector<HTMLInputElement>("input[placeholder*='标题']")!.value,
    body: () => document.querySelector(".cm-content")!.textContent ?? ""
  },
  {
    id: "aliyun-article", mode: "markdown",
    title: () => document.querySelector<HTMLInputElement>("input[placeholder*='标题']")!.value,
    body: () => document.querySelector(".CodeMirror-code")!.textContent ?? ""
  },
  {
    id: "tencentcloud-article", mode: "rich",
    title: () => document.querySelector<HTMLTextAreaElement>("textarea[placeholder*='标题']")!.value,
    body: () => document.querySelector(".ProseMirror")!.innerHTML
  },
  {
    id: "volcengine-article", mode: "markdown",
    title: () => document.querySelector<HTMLTextAreaElement>("textarea[placeholder*='标题']")!.value,
    body: () => document.querySelector<HTMLTextAreaElement>("textarea[placeholder*='Markdown']")!.value
  },
  {
    id: "oschina-article", mode: "rich", path: "/u/123456/blog/ai-write",
    title: () => document.querySelector<HTMLInputElement>("input[placeholder*='标题']")!.value,
    body: () => frameBody("iframe.cke_wysiwyg_frame").innerHTML
  },
  {
    id: "jianshu-article", mode: "markdown",
    title: () => document.querySelector<HTMLInputElement>(".note-editor input[type='text']")!.value,
    body: () => document.querySelector<HTMLTextAreaElement>("#arthur-editor")!.value,
    setup: () => document.querySelector(".new-note")!.addEventListener("click", () => insertTemplate("jianshu-note", document.querySelector(".note-editor")!))
  },
  {
    id: "sspai-article", mode: "rich",
    title: () => document.querySelector<HTMLTextAreaElement>("textarea[placeholder*='标题']")!.value,
    body: () => document.querySelector(".ck-editor__editable")!.innerHTML
  },
  {
    id: "woshipm-article", mode: "rich", path: "/writing",
    title: () => document.querySelector<HTMLInputElement>("input[name='title']")!.value,
    body: () => frameBody("#ueditor_0").innerHTML
  }
]

function load(testCase: Case): { finalClicks: string[] } {
  history.replaceState(null, "", testCase.path ?? "/")
  document.body.innerHTML = fixture(testCase.id)
  wireEditors()
  testCase.setup?.()
  const finalClicks: string[] = []
  document.addEventListener("click", event => {
    const control = (event.target as Element | null)?.closest("button, a, [role='button']")
    const label = control?.textContent?.trim() ?? ""
    if (FINAL_ACTION_PATTERN.test(label)) finalClicks.push(label)
  }, { capture: true, signal: controller.signal })
  document.addEventListener("submit", () => finalClicks.push("form submit"), { capture: true, signal: controller.signal })
  return { finalClicks }
}

let controller: AbortController

describe("批 1a 技术社区文章 adapters", () => {
  beforeEach(() => {
    controller = new AbortController()
    vi.stubGlobal("DataTransfer", TestDataTransfer)
    vi.stubGlobal("ClipboardEvent", TestClipboardEvent)
    setArticleTechTimings({ image: 150, settle: 20 })
  })

  afterEach(() => {
    controller.abort()
    setArticleTechTimings(null)
    document.body.innerHTML = ""
    history.replaceState(null, "", "/")
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test("every catalog entry has a case and an adapter", () => {
    expect(CASES.map(testCase => testCase.id).sort()).toEqual(ARTICLE_TECH_PLATFORMS.map(entry => entry.id).sort())
    for (const entry of ARTICLE_TECH_PLATFORMS) {
      expect(entry.permission).toBe("optional")
      expect(entry.stage).toBe("beta")
      expect(ARTICLE_TECH_ADAPTERS[entry.id].id).toBe(entry.id)
    }
  })

  describe.each(CASES)("$id", testCase => {
    const adapter = ARTICLE_TECH_ADAPTERS[testCase.id]

    test("fills title and body, leaves image/cover/tag warnings, and never clicks publish", async () => {
      const { finalClicks } = load(testCase)
      const skip = vi.fn()
      const result = await adapter.prepareDraft({
        task: makeTask(testCase.id),
        getAssetData: async () => "data:image/png;base64,AAAA",
        uploadProgress: { complete: vi.fn(), skip, fail: vi.fn() }
      })

      expect(testCase.title()).toBe(TITLE)
      const body = testCase.body()
      expect(body).toContain("小标题")
      expect(body).toContain("【待插入图片：正文图片-1.png】")
      expect(body).not.toContain("wesight-asset://")
      if (testCase.mode === "markdown") expect(body).toContain("## 小标题")
      else expect(body).toContain("<h2>小标题</h2>")

      expect(skip).toHaveBeenCalledTimes(1)
      expect(result.warnings.some(warning => warning.includes("正文图片-1.png") && warning.includes("未自动上传"))).toBe(true)
      expect(result.warnings.some(warning => warning.includes("封面未自动设置") && warning.includes("封面.png"))).toBe(true)
      if (testCase.tagsFilled) expect(result.warnings.some(warning => warning.startsWith("标签已填入"))).toBe(true)
      else expect(result.warnings.some(warning => warning.includes("标签未自动填写") && warning.includes("AI、前端"))).toBe(true)
      expect(result.warnings.some(warning => warning.includes("正文可能没有完整填入"))).toBe(false)
      expect(result.draftUrl).toBe(location.href)
      expect(finalClicks).toEqual([])
    }, 10_000)

    test("reports logged in on the editor page", async () => {
      load(testCase)
      await expect(adapter.detectAccount()).resolves.toEqual({ loggedIn: true })
    })

    test("reports login_required when a login form is showing", async () => {
      load(testCase)
      document.body.insertAdjacentHTML("beforeend", "<form action='/login'><input type='password'></form>")
      const account = await adapter.detectAccount()
      expect(account.loggedIn).toBe(false)
      expect(account.message).toContain("请先登录")
    })
  })

  test("site-specific logged-out redirects are detected", async () => {
    history.replaceState(null, "", "/")
    await expect(ARTICLE_TECH_ADAPTERS["woshipm-article"].detectAccount()).resolves.toMatchObject({ loggedIn: false })
    history.replaceState(null, "", "/sign_in")
    await expect(ARTICLE_TECH_ADAPTERS["jianshu-article"].detectAccount()).resolves.toMatchObject({ loggedIn: false })
    history.replaceState(null, "", "/user/login")
    await expect(ARTICLE_TECH_ADAPTERS["segmentfault-article"].detectAccount()).resolves.toMatchObject({ loggedIn: false })
    history.replaceState(null, "", "/home/login")
    await expect(ARTICLE_TECH_ADAPTERS["oschina-article"].detectAccount()).resolves.toMatchObject({ loggedIn: false })
  })

  test("truncates titles to the platform limit and says so", async () => {
    const testCase = CASES.find(candidate => candidate.id === "woshipm-article")!
    load(testCase)
    const longTitle = "长".repeat(80)
    const result = await ARTICLE_TECH_ADAPTERS["woshipm-article"].prepareDraft({
      task: makeTask("woshipm-article", longTitle),
      getAssetData: async () => "data:image/png;base64,AAAA"
    })
    expect(testCase.title()).toBe("长".repeat(50))
    expect(result.warnings[0]).toContain("50")
  })

  test("throws a readable error when the editor is missing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      document.body.innerHTML = "<input placeholder='请输入标题'><button>发布</button>"
      const pending = ARTICLE_TECH_ADAPTERS["segmentfault-article"].prepareDraft({
        task: makeTask("segmentfault-article"),
        getAssetData: async () => ""
      })
      const assertion = expect(pending).rejects.toThrow("页面结构可能已更新，未找到正文编辑器")
      await vi.advanceTimersByTimeAsync(25_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  test("OSChina derives the blog editor route from the signed-in user's space link", () => {
    history.replaceState(null, "", "/")
    document.body.innerHTML = "<a href='https://my.oschina.net/u/987654'>我的空间</a>"
    expect(oschinaEditorRoute()).toBe("https://my.oschina.net/u/987654/blog/ai-write")
    document.body.innerHTML = ""
    expect(oschinaEditorRoute()).toBeNull()
  })

  test("OSChina clicks top-right avatar inner div to reveal /u/<uid>/blog/ai-write and navigates via editorPending", async () => {
    history.replaceState(null, "", "/")
    document.body.innerHTML = "<a class='avatar'><div><div class='avatar-text'>向</div></div></a>"
    document.querySelector("a.avatar > div")!.addEventListener("click", () => {
      const link = document.createElement("a")
      link.href = "https://my.oschina.net/u/987654/blog/ai-write"
      link.textContent = "发布博客/智写"
      document.body.appendChild(link)
    })

    const result = await ARTICLE_TECH_ADAPTERS["oschina-article"].prepareDraft({
      task: makeTask("oschina-article"),
      getAssetData: async () => "data:image/png;base64,AQID"
    })
    expect(result).toEqual({
      draftUrl: "https://my.oschina.net/u/987654/blog/ai-write",
      warnings: [],
      editorPending: true
    })
  })

  test("OSChina ai-write page uploads images via hidden aie-image input and fills AiEditor body", async () => {
    history.replaceState(null, "", "/u/987654/blog/ai-write")
    document.body.innerHTML = `
      <input class="title-input" placeholder="请输入文章标题">
      <aie-image><input type="file" accept="image/*" multiple style="display:none"></aie-image>
      <div class="tiptap ProseMirror aie-content" contenteditable="true"></div>`
    const input = document.querySelector<HTMLInputElement>("aie-image input[type='file']")!
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    const editor = document.querySelector<HTMLElement>(".aie-content")!
    let selectedAll = false
    editor.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.key.toLowerCase() === "a" && (keyEvent.metaKey || keyEvent.ctrlKey)) selectedAll = true
      else if (keyEvent.key === "Backspace" && selectedAll) {
        editor.innerHTML = ""
        selectedAll = false
      }
    })
    input.addEventListener("change", () => {
      const img = document.createElement("img")
      img.src = "https://oscimg.oschina.net/oscnet/up-1.png"
      editor.appendChild(img)
    })

    const complete = vi.fn()
    const result = await ARTICLE_TECH_ADAPTERS["oschina-article"].prepareDraft({
      task: makeTask("oschina-article"),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(document.querySelector<HTMLInputElement>("input.title-input")!.value).toBe(TITLE)
    expect(complete).toHaveBeenCalledOnce()
    expect(editor.innerHTML).toContain("https://oscimg.oschina.net/oscnet/up-1.png")
    expect(editor.querySelectorAll("img")).toHaveLength(1)
    expect(result.warnings.some(w => w.includes("未自动上传"))).toBe(false)
  })

  test("new-draft lookup never returns a final publish control", () => {
    document.body.innerHTML = "<button>发布文章</button><button>写文章并发布</button><a href='#'>写文章</a>"
    expect(findActionByText(["写文章"])?.tagName).toBe("A")
    document.body.innerHTML = "<button>发布文章</button>"
    expect(findActionByText(["文章"])).toBeNull()
  })

  test("uploads images via paste in Markdown CodeMirror 5 editor, clears pre-pasted lines, and replaces asset tokens", async () => {
    setArticleTechTimings({ image: 200, settle: 20 })
    document.body.innerHTML = fixture("51cto-article")
    const textarea = document.querySelector<HTMLTextAreaElement>(".CodeMirror textarea")!
    const code = document.querySelector<HTMLElement>(".CodeMirror-code")!
    let selectedAll = false
    textarea.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.key.toLowerCase() === "a" && (keyEvent.metaKey || keyEvent.ctrlKey)) {
        selectedAll = true
      } else if (keyEvent.key === "Backspace" && selectedAll) {
        code.textContent = ""
        selectedAll = false
      }
    })
    textarea.addEventListener("paste", event => {
      const data = (event as unknown as TestClipboardEvent).clipboardData
      if (data?.files.length) {
        code.textContent = `${code.textContent ?? ""}\n![](https://s2.51cto.com/images/upload-1.png)`
        selectedAll = false
        event.preventDefault()
        return
      }
      const text = data?.getData("text/plain") ?? ""
      code.textContent = `${code.textContent ?? ""}${text}`
      event.preventDefault()
    })

    const adapter = createTechArticleAdapter({
      id: "51cto-article",
      siteName: "51CTO",
      titleSelectors: ["input[placeholder*='标题']"],
      editors: [{ selector: ".CodeMirror", mode: "markdown" }],
      pasteImages: true,
      settingsHint: "提示"
    })
    const complete = vi.fn()
    const skip = vi.fn()
    const result = await adapter.prepareDraft({
      task: makeTask("51cto-article"),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip, fail: vi.fn() }
    })

    expect(complete).toHaveBeenCalledOnce()
    expect(skip).not.toHaveBeenCalled()
    expect(code.textContent).toContain("![示意图](https://s2.51cto.com/images/upload-1.png)")
    expect(code.textContent?.match(/upload-1\.png/g)).toHaveLength(1)
    expect(code.textContent).not.toContain("【待插入图片")
    expect(result.warnings.some(w => w.includes("未自动上传"))).toBe(false)
  })

  test("uploads images via toolbar file input in rich editor and bails out fast when unsupported", async () => {
    setArticleTechTimings({ image: 150, settle: 20 })
    document.body.innerHTML = `
      <textarea placeholder="请输入标题"></textarea>
      <div class="toolbar"><button type="button" aria-label="图片">图</button><input type="file" accept="image/*" style="display:none"></div>
      <div class="ck-editor__editable" contenteditable="true"></div>`
    const input = document.querySelector<HTMLInputElement>("input[type='file']")!
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null })
    const editor = document.querySelector<HTMLElement>(".ck-editor__editable")!
    let selectedAll = false
    editor.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.key.toLowerCase() === "a" && (keyEvent.metaKey || keyEvent.ctrlKey)) selectedAll = true
      else if (keyEvent.key === "Backspace" && selectedAll) {
        editor.innerHTML = ""
        selectedAll = false
      }
    })
    input.addEventListener("change", () => {
      const img = document.createElement("img")
      img.src = "https://cdn.sspai.com/uploaded-1.png"
      editor.appendChild(img)
    })

    const adapter = createTechArticleAdapter({
      id: "sspai-article",
      siteName: "少数派",
      titleSelectors: ["textarea[placeholder*='标题']"],
      editors: [{ selector: ".ck-editor__editable[contenteditable='true']", mode: "rich" }],
      imageInputs: [".toolbar input[type='file'][accept*='image']"],
      settingsHint: "提示"
    })
    const complete = vi.fn()
    await adapter.prepareDraft({
      task: makeTask("sspai-article"),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(complete).toHaveBeenCalledOnce()
    expect(editor.querySelectorAll("img")).toHaveLength(1)
    expect(editor.innerHTML).toContain("https://cdn.sspai.com/uploaded-1.png")

    // Fast bailout check: unsupported paste with 2 images only waits once (150ms), not twice
    document.body.innerHTML = `<input placeholder="请输入标题"><textarea placeholder="Markdown"></textarea>`
    const baseTask = makeTask("volcengine-article")
    const secondAsset: PublishAssetV1 = { id: "3".repeat(64), fileName: "正文图片-2.png", mimeType: "image/png", size: 3, sha256: "3".repeat(64) }
    baseTask.assets.push(secondAsset)
    baseTask.article.markdown += `\n![](wesight-asset://${secondAsset.id})`
    baseTask.article.html += `<p><img src="wesight-asset://${secondAsset.id}"></p>`
    const skip = vi.fn()
    const failingAdapter = createTechArticleAdapter({
      id: "volcengine-article",
      siteName: "火山引擎",
      titleSelectors: ["input[placeholder*='标题']"],
      editors: [{ selector: "textarea[placeholder*='Markdown']", mode: "markdown" }],
      pasteImages: true,
      settingsHint: "提示"
    })
    const started = Date.now()
    const failResult = await failingAdapter.prepareDraft({
      task: baseTask,
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete: vi.fn(), skip, fail: vi.fn() }
    })
    expect(Date.now() - started).toBeLessThan(800)
    expect(skip).toHaveBeenCalledTimes(2)
    expect(failResult.warnings.filter(w => w.includes("未自动上传"))).toHaveLength(2)
  })

  test("51CTO uploads body images via mavon-editor .op-image input without touching .upload-img cover input", async () => {
    document.body.innerHTML = `
      <input placeholder="请输入标题">
      <div class="upload-img"><input type="file" class="upload_input" accept="image/*"></div>
      <div class="op-image"><div class="dropdown-item"><input type="file" accept="image/png,image/jpeg" style="display:none"></div></div>
      <textarea class="write-area auto-textarea-input"></textarea>`
    const coverInput = document.querySelector<HTMLInputElement>(".upload_input")!
    const bodyInput = document.querySelector<HTMLInputElement>(".op-image input[type='file']")!
    const textarea = document.querySelector<HTMLTextAreaElement>("textarea.write-area")!
    Object.defineProperty(coverInput, "files", { configurable: true, writable: true, value: null })
    Object.defineProperty(bodyInput, "files", { configurable: true, writable: true, value: null })
    const coverChange = vi.fn()
    coverInput.addEventListener("change", coverChange)
    bodyInput.addEventListener("change", () => {
      textarea.value += "\n![](https://s2.51cto.com/images/mavon-1.png)"
    })

    const complete = vi.fn()
    const result = await ARTICLE_TECH_ADAPTERS["51cto-article"].prepareDraft({
      task: makeTask("51cto-article"),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(coverChange).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledOnce()
    expect(textarea.value).toContain("![示意图](https://s2.51cto.com/images/mavon-1.png)")
    expect(textarea.value.match(/mavon-1\.png/g)).toHaveLength(1)
    expect(result.warnings.some(w => w.includes("未自动上传"))).toBe(false)
  })

  test("Aliyun ignores transient img.alicdn.com/imgextra placeholder and waits for real ucc.alicdn.com URL", async () => {
    setArticleTechTimings({ image: 500, settle: 20 })
    document.body.innerHTML = `
      <input placeholder="请输入标题">
      <textarea class="textarea"></textarea>`
    const textarea = document.querySelector<HTMLTextAreaElement>("textarea.textarea")!
    textarea.addEventListener("paste", event => {
      const data = (event as unknown as TestClipboardEvent).clipboardData
      if (!data?.files.length) return
      event.preventDefault()
      textarea.value = "![](https://img.alicdn.com/imgextra/i2/O1CN01175GA423RTFze81HN_!!6000000007252-2-tps-512-383.png)"
      window.setTimeout(() => {
        textarea.value = "![](https://ucc.alicdn.com/pic/developer-ecology/real-1.png)"
      }, 60)
    })

    const complete = vi.fn()
    await ARTICLE_TECH_ADAPTERS["aliyun-article"].prepareDraft({
      task: makeTask("aliyun-article"),
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(complete).toHaveBeenCalledOnce()
    expect(textarea.value).toContain("https://ucc.alicdn.com/pic/developer-ecology/real-1.png")
    expect(textarea.value).not.toContain("img.alicdn.com/imgextra")
  })

  test("Jianshu waits asynchronously for 新建文章 when SPA hydrates after QUICK_WAIT_MS", async () => {
    document.body.innerHTML = "<div id='root'></div>"
    window.setTimeout(() => {
      const root = document.getElementById("root")!
      root.innerHTML = `<button class="new-note">新建文章</button><div class="note-editor"></div>`
      root.querySelector(".new-note")!.addEventListener("click", () => {
        root.querySelector(".note-editor")!.innerHTML = `
          <input value="无标题文章">
          <div class="kalamu-area" contenteditable="true"></div>`
      })
    }, 1_650)

    const result = await ARTICLE_TECH_ADAPTERS["jianshu-article"].prepareDraft({
      task: makeTask("jianshu-article"),
      getAssetData: async () => "data:image/png;base64,AQID"
    })

    expect(document.querySelector<HTMLInputElement>(".note-editor input")!.value).toBe(TITLE)
    expect(document.querySelector(".kalamu-area")!.textContent).toContain("小标题")
    expect(result.draftUrl).toBe(location.href)
  }, 10_000)

  test("TencentCloud splits HTML at asset boundaries and pastes image Files inline on #cdc-rich-editor", async () => {
    setArticleTechTimings({ image: 500, settle: 20 })
    document.body.innerHTML = `
      <textarea class="cdc-article-editor__title-input" placeholder="请输入标题"></textarea>
      <div id="cdc-rich-editor" class="tiptap ProseMirror cdc-rich-editor" contenteditable="true"></div>`
    const editor = document.querySelector<HTMLElement>("#cdc-rich-editor")!
    // Tiptap React NodeView ignores text/html paste; only File paste inserts a native node-image.
    editor.addEventListener("paste", event => {
      const data = (event as unknown as TestClipboardEvent).clipboardData
      if (!data?.files.length) return
      event.preventDefault()
      const wrapper = document.createElement("div")
      wrapper.className = "react-renderer node-image"
      const img = document.createElement("img")
      img.src = "blob:https://cloud.tencent.com/temp-preview-1"
      wrapper.appendChild(img)
      editor.appendChild(wrapper)
      window.setTimeout(() => {
        img.src = "https://developer-private-1258344699.cos.ap-guangzhou.myqcloud.com/editor/image/real-1.png"
      }, 60)
    })

    const task = makeTask("tencentcloud-article")
    task.article.html = `<h2>第一段标题</h2><p>前置正文</p><p><img src="wesight-asset://${"1".repeat(64)}"></p><p>后置正文</p>`
    const complete = vi.fn()
    const result = await ARTICLE_TECH_ADAPTERS["tencentcloud-article"].prepareDraft({
      task,
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(complete).toHaveBeenCalledOnce()
    expect(editor.querySelectorAll(".node-image img")).toHaveLength(1)
    expect(editor.innerHTML).toContain("https://developer-private-1258344699.cos.ap-guangzhou.myqcloud.com/editor/image/real-1.png")
    expect(editor.innerHTML).toContain("第一段标题")
    expect(editor.innerHTML).toContain("后置正文")
    expect(editor.innerHTML).not.toContain("blob:")
    expect(editor.innerHTML.indexOf("前置正文")).toBeLessThan(editor.innerHTML.indexOf("real-1.png"))
    expect(editor.innerHTML.indexOf("real-1.png")).toBeLessThan(editor.innerHTML.indexOf("后置正文"))
    expect(result.warnings.some(w => w.includes("未自动上传"))).toBe(false)
  })

  test("Volcengine uploads via ByteMD CodeMirror paste and avoids false incomplete warning when DOM is virtualized", async () => {
    setArticleTechTimings({ image: 500, settle: 20 })
    document.body.innerHTML = `
      <input placeholder="请输入标题">
      <div class="arco-upload arco-upload-type-picture-card"><input type="file" accept="image/*"></div>
      <div class="bytemd-editor"><div class="CodeMirror cm-s-default CodeMirror-wrap"><textarea></textarea><div class="CodeMirror-code"></div></div></div>`
    const coverInput = document.querySelector<HTMLInputElement>(".arco-upload input[type='file']")!
    const coverChange = vi.fn()
    coverInput.addEventListener("change", coverChange)
    const textarea = document.querySelector<HTMLTextAreaElement>(".CodeMirror textarea")!
    const code = document.querySelector<HTMLElement>(".CodeMirror-code")!
    let fullValue = ""
    let selectedAll = false
    textarea.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent
      if (keyEvent.key.toLowerCase() === "a" && (keyEvent.metaKey || keyEvent.ctrlKey)) selectedAll = true
      else if (keyEvent.key === "Backspace" && selectedAll) {
        fullValue = ""
        code.textContent = ""
        selectedAll = false
      }
    })
    textarea.addEventListener("paste", event => {
      const data = (event as unknown as TestClipboardEvent).clipboardData
      if (data?.files.length) {
        event.preventDefault()
        fullValue += "\n![](https://p3-sign.byteimg.com/tos-cn-i-tlddhu82om/real-1.png)"
        code.textContent = fullValue
        selectedAll = false
        return
      }
      const text = data?.getData("text/plain") ?? ""
      fullValue += text
      // Simulate CodeMirror 5 line virtualization: only the tail viewport lines are in the DOM.
      code.textContent = fullValue.slice(-80)
      event.preventDefault()
    })

    const longTask = makeTask("volcengine-article")
    longTask.article.markdown = `${"第一段很长的内容".repeat(20)}\n\n![示意图](wesight-asset://${"1".repeat(64)})\n\n末尾总结段落用于验证虚拟化尾行。`
    const complete = vi.fn()
    const result = await ARTICLE_TECH_ADAPTERS["volcengine-article"].prepareDraft({
      task: longTask,
      getAssetData: async () => "data:image/png;base64,AQID",
      uploadProgress: { complete, skip: vi.fn(), fail: vi.fn() }
    })

    expect(coverChange).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledOnce()
    expect(fullValue).toContain("![示意图](https://p3-sign.byteimg.com/tos-cn-i-tlddhu82om/real-1.png)")
    expect(result.warnings.some(w => w.includes("正文可能没有完整填入"))).toBe(false)
    expect(result.warnings.some(w => w.includes("未自动上传"))).toBe(false)
  })
})
