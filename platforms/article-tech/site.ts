import { sanitizePlatformHtml } from "~lib/content"
import type { ARTICLE_TECH_PLATFORMS } from "~platforms/catalog/article-tech"
import { PLATFORM_CONFIG } from "~platforms/config"
import { fillTextControl, loginPageDetected, prepareArticle, referencedAssets, waitForAny } from "~platforms/dom"
import { PlatformPageChangedError, type AccountDetection, type PlatformAdapter, type PrepareDraftContext, type PrepareDraftResult } from "~platforms/types"
import type { PublishAssetV1 } from "~types/protocol"

import {
  clearEditor,
  FINAL_ACTION_PATTERN,
  fillMarkdownEditor,
  fillRichEditor,
  fillTitleControl,
  findActionByText,
  findEditor,
  waitForEditor,
  type EditorCandidate,
  type FoundEditor
} from "~platforms/article-tech/editor"

export type ArticleTechPlatformId = (typeof ARTICLE_TECH_PLATFORMS)[number]["id"]

export interface TechArticleSite {
  id: ArticleTechPlatformId
  /** Site name used in user-facing messages, e.g. "博客园". */
  siteName: string
  titleSelectors: readonly string[]
  /** Body editors in priority order; sites that let users pick Markdown or rich text list both. */
  editors: readonly EditorCandidate[]
  /** A plain text input that takes comma-separated tags on the editor page itself. */
  tagInputSelectors?: readonly string[]
  /** File inputs owned by the editor's image tool; scoped so cover inputs never match. */
  imageInputs?: readonly string[]
  /** Toolbar buttons that reveal `imageInputs` when they are created lazily. */
  imageTriggers?: readonly string[]
  /** The editor uploads image files pasted into the body. */
  pasteImages?: boolean
  /**
   * For rich editors (e.g. Tiptap React NodeView) that strip raw `<img>` tags
   * from pasted/written HTML: split HTML at image boundaries, insert text/HTML
   * chunks via `execCommand('insertHTML')`, and paste image Files inline.
   */
  inlinePasteImages?: boolean
  /** Site-driven image upload for editors whose image tool uses a custom dialog. */
  uploadImage?: (file: File, editor: FoundEditor) => Promise<boolean>
  /** Optional predicate rejecting transient loading/placeholder image URLs during upload polling. */
  uploadedImageFilter?: (url: string) => boolean
  /** Login pages that do not match the generic login/passport URL heuristic. */
  loginUrlPattern?: RegExp
  /** Hostnames that only serve login pages. */
  loginHosts?: readonly string[]
  /** When set, a page whose path does not match is treated as a logged-out redirect. */
  editorPathPattern?: RegExp
  /** Pages that mean the account cannot write yet (e.g. a creator application form), with the message to show. */
  blockedPages?: readonly { pattern: RegExp; message: string }[]
  /** Text of a same-page control that opens a fresh draft (never a publish button). */
  newDraftTexts?: readonly string[]
  /** Non-button elements (e.g. a styled DIV) that may carry one of newDraftTexts. */
  newDraftSelectors?: readonly string[]
  /** Text of first-time welcome/guide modal buttons to dismiss before locating the editor. */
  dismissModalTexts?: readonly string[]
  /** For sites whose editor URL needs the user id: the editor URL derived from the current page. */
  editorRoute?: () => string | null | Promise<string | null>
  /** Shown after filling, e.g. which publish settings still need the user. */
  settingsHint: string
}

const TITLE_WAIT_MS = 20_000
const QUICK_WAIT_MS = 1_500
const NEW_DRAFT_WAIT_MS = 15_000
const DEFAULT_IMAGE_TIMEOUT_MS = 15_000
const DEFAULT_SETTLE_MS = 60

let imageTimeoutMs = DEFAULT_IMAGE_TIMEOUT_MS
let settleMs = DEFAULT_SETTLE_MS

/** Test hook: shorten image upload and clear-editor waits; `null` restores defaults. */
export function setArticleTechTimings(value: { image: number; settle: number } | null): void {
  imageTimeoutMs = value?.image ?? DEFAULT_IMAGE_TIMEOUT_MS
  settleMs = value?.settle ?? DEFAULT_SETTLE_MS
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs: number, interval = 200): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() >= deadline) return null
    await sleep(interval)
  }
}

function isHidden(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (!(current instanceof HTMLElement)) continue
    if (current.hidden || current.getAttribute("aria-hidden") === "true") return true
    const display = current.style.display.trim().toLowerCase()
    const visibility = current.style.visibility.trim().toLowerCase()
    if (display === "none" || visibility === "hidden") return true
  }
  return false
}

function safeClick(element: HTMLElement | null): boolean {
  if (!element || isHidden(element)) return false
  const text = `${element.textContent ?? ""} ${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`.trim()
  if (FINAL_ACTION_PATTERN.test(text)) return false
  element.click()
  return true
}

function findFileInput(selectors: readonly string[]): HTMLInputElement | null {
  for (const selector of selectors) {
    let candidates: HTMLInputElement[]
    try {
      candidates = Array.from(document.querySelectorAll<HTMLInputElement>(selector))
    } catch {
      continue
    }
    const found = candidates.find(input => input instanceof HTMLInputElement && input.type === "file" && !input.disabled)
    if (found) return found
  }
  return null
}

function findVisibleControl(selectors: readonly string[]): HTMLElement | null {
  for (const selector of selectors) {
    let candidates: HTMLElement[]
    try {
      candidates = Array.from(document.querySelectorAll<HTMLElement>(selector))
    } catch {
      continue
    }
    const found = candidates.find(element => !isHidden(element))
    if (found) return found
  }
  return null
}

function dataUrlToFile(dataUrl: string, asset: PublishAssetV1): File {
  const [header, payload = ""] = dataUrl.split(",", 2)
  const binary = (header ?? "").includes(";base64") ? atob(payload) : decodeURIComponent(payload)
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
  return new File([bytes], asset.fileName, { type: asset.mimeType })
}

function normalizeImageUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/^\/\/[a-z0-9.-]+\.[a-z]{2,}\//i.test(trimmed)) return `https:${trimmed}`
  return null
}

function markdownImageUrls(text: string): string[] {
  const urls: string[] = []
  const patterns = [
    /!\[[^\]]*\]\(\s*<?((?:https?:)?\/\/[^\s)>'"]+)/gi,
    /<img\b[^>]*\bsrc=["']((?:https?:)?\/\/[^"']+)["']/gi
  ]
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const normalized = match[1] ? normalizeImageUrl(match[1]) : null
      if (normalized) urls.push(normalized)
    }
  }
  return urls
}

function snapshotEditorImages(editor: FoundEditor, editorOnly = false): Set<string> {
  const urls = new Set<string>()
  const roots: ParentNode[] = editorOnly
    ? [editor.element]
    : editor.element.ownerDocument === document
      ? [document]
      : [document, editor.element.ownerDocument]
  for (const root of roots) {
    for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img"))) {
      const url = normalizeImageUrl(img.currentSrc || img.src || img.getAttribute("src") || "")
      if (url) urls.add(url)
    }
  }
  if (editor.mode === "markdown") {
    const raw = editor.display instanceof HTMLTextAreaElement
      ? editor.display.value
      : editor.display.textContent ?? ""
    for (const url of markdownImageUrls(raw)) urls.add(url)
  }
  return urls
}

async function waitForNewEditorImage(
  editor: FoundEditor,
  previous: ReadonlySet<string>,
  filter?: (url: string) => boolean,
  editorOnly = false
): Promise<string | null> {
  return waitFor(() => {
    for (const url of snapshotEditorImages(editor, editorOnly)) {
      if (!previous.has(url) && (!filter || filter(url))) return url
    }
    return null
  }, imageTimeoutMs, 200)
}

function dispatchImagePaste(element: HTMLElement, file: File): boolean {
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const ClipboardConstructor = view?.ClipboardEvent ?? globalThis.ClipboardEvent
  const TransferConstructor = view?.DataTransfer ?? globalThis.DataTransfer
  if (typeof ClipboardConstructor === "undefined" || typeof TransferConstructor === "undefined") return false
  const transfer = new TransferConstructor()
  transfer.items.add(file)
  element.dispatchEvent(new ClipboardConstructor("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
  return true
}

async function uploadEditorImage(
  site: TechArticleSite,
  editor: FoundEditor,
  context: PrepareDraftContext,
  asset: PublishAssetV1
): Promise<string | null> {
  if (site.uploadImage) {
    const previous = snapshotEditorImages(editor)
    const file = dataUrlToFile(await context.getAssetData(asset), asset)
    if (await site.uploadImage(file, editor)) {
      const url = await waitForNewEditorImage(editor, previous, site.uploadedImageFilter)
      if (url) return url
    }
  }
  if (site.imageInputs?.length) {
    let input = findFileInput(site.imageInputs)
    if (!input && site.imageTriggers?.length) {
      if (safeClick(findVisibleControl(site.imageTriggers))) {
        input = await waitFor(() => findFileInput(site.imageInputs!), Math.min(3_000, imageTimeoutMs), 150)
      }
    }
    if (input) {
      const previous = snapshotEditorImages(editor)
      const transfer = new DataTransfer()
      transfer.items.add(dataUrlToFile(await context.getAssetData(asset), asset))
      input.files = transfer.files
      input.dispatchEvent(new Event("change", { bubbles: true }))
      input.dispatchEvent(new Event("input", { bubbles: true }))
      const url = await waitForNewEditorImage(editor, previous, site.uploadedImageFilter)
      if (url) return url
    }
  }
  if (site.pasteImages) {
    const previous = snapshotEditorImages(editor)
    const file = dataUrlToFile(await context.getAssetData(asset), asset)
    editor.element.focus()
    if (dispatchImagePaste(editor.element, file)) {
      return waitForNewEditorImage(editor, previous, site.uploadedImageFilter)
    }
  }
  return null
}

function loggedOut(site: TechArticleSite): boolean {
  if (loginPageDetected()) return true
  if (site.loginUrlPattern?.test(location.href)) return true
  if (site.loginHosts?.includes(location.hostname)) return true
  return Boolean(site.editorPathPattern && !site.editorPathPattern.test(location.pathname))
}

function assetPlaceholder(asset: PublishAssetV1): string {
  return `【待插入图片：${asset.fileName}】`
}

/**
 * The batch does not use undocumented upload APIs, so referenced images become
 * visible placeholders that the user replaces through the site's own editor.
 */
function replaceImages(markdown: string, html: string, assets: readonly PublishAssetV1[]): { markdown: string; html: string } {
  let nextMarkdown = markdown
  for (const asset of assets) {
    const token = `wesight-asset://${asset.id}`
    const escaped = token.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    nextMarkdown = nextMarkdown
      .replace(new RegExp(`!\\[[^\\]]*\\]\\(<?${escaped}>?(?:\\s+"[^"]*")?\\)`, "g"), assetPlaceholder(asset))
      .split(token).join(assetPlaceholder(asset))
  }
  const parsed = new DOMParser().parseFromString(html, "text/html")
  for (const image of Array.from(parsed.body.querySelectorAll("img"))) {
    const source = image.getAttribute("src") ?? ""
    if (!source.startsWith("wesight-asset://")) continue
    const asset = assets.find(candidate => source === `wesight-asset://${candidate.id}`)
    image.replaceWith(parsed.createTextNode(asset ? assetPlaceholder(asset) : "【待插入图片】"))
  }
  return { markdown: nextMarkdown, html: parsed.body.innerHTML }
}

type InlineSegment =
  | { type: "html"; html: string }
  | { type: "asset"; asset: PublishAssetV1 }

function localImagePlaceholder(src: string, alt: string): string {
  const cleaned = src.split(/[?#]/, 1)[0] ?? ""
  const base = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? ""
  return `【待插入图片：${base || alt.trim() || "未解析本地图片"}】`
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function splitHtmlByAssets(html: string, assets: readonly PublishAssetV1[]): InlineSegment[] {
  const assetById = new Map(assets.map(asset => [asset.id, asset]))
  const parsed = new DOMParser().parseFromString(sanitizePlatformHtml(html), "text/html")
  const segments: InlineSegment[] = []
  let htmlBuffer = ""

  const flushHtml = () => {
    if (htmlBuffer.trim()) segments.push({ type: "html", html: htmlBuffer })
    htmlBuffer = ""
  }

  const processNode = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? ""
      if (text) htmlBuffer += escapeHtmlText(text)
      return
    }
    if (!(node instanceof Element)) return
    if (node.tagName === "IMG") {
      const src = (node.getAttribute("src") ?? "").trim()
      const match = /^wesight-asset:\/\/([^?#]+)/.exec(src)
      const asset = match?.[1] ? assetById.get(match[1]) : undefined
      if (asset) {
        flushHtml()
        segments.push({ type: "asset", asset })
        return
      }
      if (!/^https?:\/\//i.test(src)) {
        htmlBuffer += `<p>${localImagePlaceholder(src, node.getAttribute("alt") ?? "")}</p>`
        return
      }
      htmlBuffer += node.outerHTML
      return
    }
    if (node.querySelector("img")) {
      let inlineChunk = ""
      const flushInline = () => {
        if (inlineChunk.trim()) htmlBuffer += `<p>${inlineChunk}</p>`
        inlineChunk = ""
      }
      for (const child of Array.from(node.childNodes)) {
        if (child instanceof Element && (child.tagName === "IMG" || child.querySelector("img"))) {
          flushInline()
          processNode(child)
        } else if (child.nodeType === Node.TEXT_NODE) {
          inlineChunk += escapeHtmlText(child.textContent ?? "")
        } else if (child instanceof Element) {
          inlineChunk += child.outerHTML
        }
      }
      flushInline()
      return
    }
    htmlBuffer += node.outerHTML
  }

  for (const child of Array.from(parsed.body.childNodes)) processNode(child)
  flushHtml()
  return segments
}

function moveCaretToEnd(element: HTMLElement): void {
  element.focus()
  const selection = element.ownerDocument.defaultView?.getSelection?.()
  if (!selection) return
  try {
    const range = element.ownerDocument.createRange()
    const last = element.lastElementChild
    if (last && !last.matches("img, figure, .node-image") && !last.querySelector("img")) {
      range.selectNodeContents(last)
      range.collapse(false)
    } else {
      range.selectNodeContents(element)
      range.collapse(false)
    }
    selection.removeAllRanges()
    selection.addRange(range)
  } catch {
    // Best effort.
  }
  element.ownerDocument.dispatchEvent(new Event("selectionchange"))
}

async function ensureTrailingParagraph(element: HTMLElement): Promise<void> {
  const last = element.lastElementChild
  if (!last) return
  const isImageBlock = last.matches("img, figure, .node-image")
    || (Boolean(last.querySelector("img")) && !(last.textContent ?? "").trim())
  if (!isImageBlock) return
  moveCaretToEnd(element)
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const KeyboardConstructor = view?.KeyboardEvent ?? globalThis.KeyboardEvent
  if (typeof KeyboardConstructor !== "undefined") {
    for (const [key, code, keyCode] of [["ArrowRight", "ArrowRight", 39], ["Enter", "Enter", 13]] as const) {
      element.dispatchEvent(new KeyboardConstructor("keydown", { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true } as KeyboardEventInit))
      element.dispatchEvent(new KeyboardConstructor("keyup", { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true } as KeyboardEventInit))
    }
  }
  await sleep(settleMs)
}

async function insertHtmlChunk(element: HTMLElement, chunkHtml: string): Promise<void> {
  moveCaretToEnd(element)
  await sleep(Math.min(40, settleMs))
  let inserted = false
  try {
    const owner = element.ownerDocument
    if (typeof owner.execCommand === "function") {
      inserted = owner.execCommand("insertHTML", false, chunkHtml)
    }
  } catch {
    inserted = false
  }
  if (!inserted) {
    element.insertAdjacentHTML("beforeend", chunkHtml)
  }
  await sleep(settleMs)
}

async function fillInlineRichBody(
  site: TechArticleSite,
  editor: FoundEditor,
  context: PrepareDraftContext,
  rawHtml: string,
  assets: readonly PublishAssetV1[]
): Promise<{ filled: boolean; missing: PublishAssetV1[] }> {
  await clearEditor(editor, settleMs)
  const segments = splitHtmlByAssets(rawHtml, assets)
  const missing: PublishAssetV1[] = []
  let uploadedCount = 0
  let uploadFailed = false

  if (assets.length) context.reportProgress?.(`正在通过${site.siteName}编辑器上传图片`)

  for (const segment of segments) {
    if (segment.type === "html") {
      await insertHtmlChunk(editor.element, segment.html)
      continue
    }
    const { asset } = segment
    let url: string | null = null
    if (!uploadFailed) {
      try {
        moveCaretToEnd(editor.element)
        await sleep(Math.min(40, settleMs))
        const previous = snapshotEditorImages(editor, true)
        const file = dataUrlToFile(await context.getAssetData(asset), asset)
        if (dispatchImagePaste(editor.element, file)) {
          url = await waitForNewEditorImage(editor, previous, site.uploadedImageFilter, true)
        }
      } catch {
        url = null
      }
    }
    if (url) {
      uploadedCount++
      context.uploadProgress?.complete(asset)
      await sleep(Math.min(150, imageTimeoutMs))
      await ensureTrailingParagraph(editor.element)
    } else {
      if (uploadedCount === 0) uploadFailed = true
      missing.push(asset)
      context.uploadProgress?.skip?.(asset)
      await insertHtmlChunk(editor.element, `<p>${assetPlaceholder(asset)}</p>`)
    }
  }

  const EventConstructor = editor.element.ownerDocument.defaultView?.Event ?? Event
  editor.element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
  editor.element.dispatchEvent(new EventConstructor("change", { bubbles: true }))
  editor.element.dispatchEvent(new EventConstructor("blur", { bubbles: true }))
  const filled = Boolean((editor.display.textContent ?? "").replace(/\s+/g, "")) || uploadedCount > 0
  return { filled, missing }
}

function assertNotBlocked(site: TechArticleSite): void {
  const blocked = site.blockedPages?.find(page => page.pattern.test(location.pathname))
  if (blocked) throw new Error(blocked.message)
}

async function openEditorPage(site: TechArticleSite, label: string): Promise<PrepareDraftResult | null> {
  assertNotBlocked(site)
  if (site.dismissModalTexts?.length) {
    const dismiss = findActionByText(site.dismissModalTexts)
    if (dismiss) {
      dismiss.click()
      await new Promise(resolve => window.setTimeout(resolve, 400))
    }
  }
  if (findEditor(site.editors)) return null
  if (site.editorRoute) {
    const target = await site.editorRoute()
    if (!target) throw new Error(`未找到${site.siteName}写文章入口，请先登录并手动打开写文章页面，然后点重试`)
    if (target !== location.href) {
      return { draftUrl: target, warnings: [], editorPending: true }
    }
    return null
  }
  if (!site.newDraftTexts?.length) return null
  if (await waitForAny(site.titleSelectors as string[], QUICK_WAIT_MS)) return null
  // Wait for SPA hydration in background tabs before declaring the new-draft entry missing.
  const deadline = Date.now() + NEW_DRAFT_WAIT_MS
  let control: HTMLElement | null = null
  for (;;) {
    assertNotBlocked(site)
    if (findEditor(site.editors) || site.titleSelectors.some(selector => Boolean(document.querySelector(selector)))) {
      return null
    }
    control = findActionByText(site.newDraftTexts, site.newDraftSelectors)
    if (control || Date.now() >= deadline) break
    await sleep(250)
  }
  if (!control) throw new PlatformPageChangedError(label, "“写文章”入口")
  if (control instanceof HTMLAnchorElement && control.target === "_blank" && control.href) {
    return { draftUrl: control.href, warnings: [], editorPending: true }
  }
  control.click()
  return null
}

export function createTechArticleAdapter(site: TechArticleSite): PlatformAdapter {
  const config = PLATFORM_CONFIG[site.id]

  async function prepare(context: PrepareDraftContext): Promise<PrepareDraftResult> {
    const early = await openEditorPage(site, config.label)
    if (early) return early
    const title = await waitForAny<HTMLElement>(site.titleSelectors as string[], TITLE_WAIT_MS)
    // The entry control may have navigated to a page this account cannot write on.
    assertNotBlocked(site)
    if (!title) throw new PlatformPageChangedError(config.label, "标题输入框")
    const editor = await waitForEditor(site.editors)
    if (!editor) throw new PlatformPageChangedError(config.label, "正文编辑器")

    const images = referencedAssets(context)
    const warnings: string[] = []
    let filled: boolean

    if (site.inlinePasteImages && editor.mode === "rich") {
      const article = prepareArticle(context, new Map(), config.titleLimit, config.shortLabel)
      warnings.push(...article.warnings)
      fillTitleControl(title, article.title)
      const inlineResult = await fillInlineRichBody(site, editor, context, context.task.article.html, images)
      filled = inlineResult.filled
      for (const asset of inlineResult.missing) {
        warnings.push(`图片“${asset.fileName}”未自动上传，正文中已留下“${assetPlaceholder(asset)}”，请用${site.siteName}编辑器插入图片后再发布`)
      }
    } else {
      const urls = new Map<string, string>()
      const missing: PublishAssetV1[] = []
      const supportsUpload = Boolean(site.uploadImage || site.imageInputs?.length || site.pasteImages)

      if (images.length && supportsUpload) {
        context.reportProgress?.(`正在通过${site.siteName}编辑器上传图片`)
        for (const asset of images) {
          let url: string | null = null
          if (site.uploadImage || urls.size > 0 || missing.length === 0) {
            try {
              url = await uploadEditorImage(site, editor, context, asset)
            } catch {
              url = null
            }
          }
          if (url) {
            urls.set(asset.id, url)
            context.uploadProgress?.complete(asset)
          } else {
            missing.push(asset)
            context.uploadProgress?.skip?.(asset)
          }
        }
        if (urls.size > 0) {
          await clearEditor(editor, settleMs)
        }
      } else {
        for (const asset of images) {
          missing.push(asset)
          context.uploadProgress?.skip?.(asset)
        }
      }

      const article = prepareArticle(context, urls, config.titleLimit, config.shortLabel)
      warnings.push(...article.warnings)
      const body = replaceImages(article.markdown, article.html, missing)
      for (const asset of missing) {
        warnings.push(`图片“${asset.fileName}”未自动上传，正文中已留下“${assetPlaceholder(asset)}”，请用${site.siteName}编辑器插入图片后再发布`)
      }

      fillTitleControl(title, article.title)
      filled = editor.mode === "markdown"
        ? fillMarkdownEditor(editor, body.markdown)
        : await fillRichEditor(editor, body.html, body.markdown, Math.max(settleMs * 25, settleMs))
    }
    if (!filled) warnings.push(`${site.siteName}正文可能没有完整填入，请检查编辑器内容，必要时手动粘贴`)

    const { tags, coverAssetId } = context.task.article
    if (tags.length) {
      const tagInput = site.tagInputSelectors?.length
        ? await waitForAny<HTMLInputElement>(site.tagInputSelectors as string[], QUICK_WAIT_MS)
        : null
      if (tagInput) {
        fillTextControl(tagInput, tags.join(","))
        warnings.push(`标签已填入：${tags.join("、")}，请确认${site.siteName}已识别`)
      } else {
        warnings.push(`标签未自动填写，请在${site.siteName}发布设置中添加：${tags.join("、")}`)
      }
    }
    if (coverAssetId) {
      const cover = context.task.assets.find(asset => asset.id === coverAssetId)
      warnings.push(`封面未自动设置，请在${site.siteName}发布设置中手动上传${cover ? `“${cover.fileName}”` : "封面"}`)
    }
    warnings.push(site.settingsHint)
    return { draftUrl: location.href, warnings }
  }

  return {
    id: site.id,
    title: config.label,
    editorUrl: config.editorUrl,
    titleLimit: config.titleLimit,
    async detectAccount(): Promise<AccountDetection> {
      return loggedOut(site) ? { loggedIn: false, message: `请先登录${site.siteName}` } : { loggedIn: true }
    },
    prepareDraft: prepare,
    retry: prepare,
    dispose() {}
  }
}
