import { noteSelector } from "~lib/page-trace"
/**
 * Shared DOM-level draft filler for 国内自媒体号 article editors (批 1b).
 *
 * Every site is described by an `ArticleEditorSpec`: semantic selectors for
 * the title, body, digest, tags and cover controls, plus the reminders the
 * user must handle by hand. The filler never clicks a final 发布 / 发表 /
 * 提交 / 群发 control and never toggles 原创 (that usually means accepting a
 * declaration). Images go only through the editor's own file input or paste
 * handler; when that cannot be confirmed the image becomes a visible
 * placeholder and a warning.
 */
import { platformPlainText, replaceAssetTokens, sanitizePlatformHtml, truncateTitle } from "~lib/content"
import type { ARTICLE_MEDIA_PLATFORMS } from "~platforms/catalog/article-media"
import { PLATFORM_CONFIG } from "~platforms/config"
import { fillTextControl, loginPageDetected, referencedAssets } from "~platforms/dom"
import {
  PlatformPageChangedError,
  type AccountDetection,
  type PlatformAdapter,
  type PrepareDraftContext,
  type PrepareDraftResult
} from "~platforms/types"
import type { PublishAssetV1 } from "~types/protocol"

export type ArticleMediaId = (typeof ARTICLE_MEDIA_PLATFORMS)[number]["id"]

export interface ArticleEditorSpec {
  id: ArticleMediaId
  /** Shown when the page is a login page or the session has expired. */
  loginMessage: string
  /** Elements that only exist while signed out (QR panels, login buttons). */
  loginSelectors?: string[]
  /** Visible button/link texts that only appear while signed out. */
  loginTexts?: string[]
  /** Hostnames that only ever serve a login page. */
  loginHosts?: string[]
  /** Site-specific signed-out check, combined with the generic ones. */
  isLoggedOut?: () => boolean
  title: string[]
  /** Contenteditable roots, or iframe selectors whose document body is the editor (UEditor). */
  body: string[]
  digest?: string[]
  tags?: string[]
  /** File inputs owned by the editor's image tool; scoped so a cover input never matches. */
  imageInputs?: string[]
  /** Toolbar buttons that reveal `imageInputs` when they are created lazily. */
  imageTriggers?: string[]
  /** The editor uploads image files pasted into the body. */
  pasteImages?: boolean
  /** Whether synthetic paste events should bubble (set false when an ancestor duplicates paste handling). */
  pasteBubbles?: boolean
  /** The editor uploads image files dropped onto the body. */
  dropImages?: boolean
  /**
   * Fill the text first with a numbered placeholder where each image goes, then
   * select each placeholder and paste the image file there. For editors whose own
   * paste handler uploads the file and inserts the image (with site-specific
   * attributes such as 知识星球's data-imageid) that a later full-body paste would drop.
   */
  inlinePasteImages?: boolean
  /**
   * Site-driven image upload for editors whose image tool is a dialog (e.g. a
   * crop step that must be confirmed). Resolves true once the file was handed
   * over; the filler then waits for the uploaded image to appear.
   */
  uploadImage?: (file: File) => Promise<boolean>
  /** Optional predicate rejecting non-CDN or transient placeholder image URLs during upload polling. */
  uploadedImageFilter?: (url: string) => boolean
  /** Adjusts the sanitized body HTML to the editor's document model before it is pasted. */
  prepareHtml?: (html: string) => string
  /** File inputs that set the article cover. */
  coverInputs?: string[]
  /** Optional confirmation button text after uploading a cover (e.g. a crop modal). */
  coverConfirmText?: string
  /** Reminders always returned, e.g. 分类 / 声明 / 发布设置. */
  notes: string[]
  /** How long to wait for the editor before reporting a page change. */
  editorTimeoutMs?: number
  /** Friendlier message when the editor never appears (e.g. a manual entry step). */
  missingEditorMessage?: string
  /** Runs first; returning a result (e.g. navigate to the real editor) skips filling. */
  beforeFill?: (context: PrepareDraftContext) => Promise<PrepareDraftResult | null>
}

/** Text of controls that would publish; the filler never clicks these. */
export const FINAL_ACTION_PATTERN = /发布|发表|提交|群发|投稿|定时/

const DEFAULT_IMAGE_TIMEOUT_MS = 15_000
const DEFAULT_PASTE_SETTLE_MS = 2_000

let imageTimeoutMs = DEFAULT_IMAGE_TIMEOUT_MS
let pasteSettleMs = DEFAULT_PASTE_SETTLE_MS

/** Test hook: shorten image upload and paste settle waits; `null` restores the defaults. */
export function setArticleMediaTimings(value: { image: number; paste: number } | null): void {
  imageTimeoutMs = value?.image ?? DEFAULT_IMAGE_TIMEOUT_MS
  pasteSettleMs = value?.paste ?? DEFAULT_PASTE_SETTLE_MS
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

export async function waitFor<T>(probe: () => T | null | undefined, timeoutMs: number, interval = 250): Promise<T | null> {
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

function first<T extends Element>(selectors: readonly string[], root: ParentNode = document, exclude?: Element | null): T | null {
  for (const selector of selectors) {
    let candidates: T[]
    try {
      candidates = Array.from(root.querySelectorAll<T>(selector))
    } catch {
      continue
    }
    const found = candidates.find(candidate => !isHidden(candidate)
      && !(exclude && (exclude === candidate || exclude.contains(candidate) || candidate.contains(exclude))))
    if (found) {
      noteSelector(selector)
      return found
    }
  }
  return null
}

function controlText(element: Element): string {
  return `${element.textContent ?? ""} ${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`.trim()
}

/** Clicks a helper control (image tool, tab) unless it looks like a final publish action. */
export function safeClick(element: HTMLElement | null): boolean {
  if (!element || FINAL_ACTION_PATTERN.test(controlText(element))) return false
  element.click()
  return true
}

export function articleLoggedOut(spec: Pick<ArticleEditorSpec, "loginSelectors" | "loginTexts" | "loginHosts" | "isLoggedOut">): boolean {
  if (loginPageDetected()) return true
  if (spec.loginHosts?.includes(location.hostname)) return true
  if (spec.loginSelectors && first(spec.loginSelectors)) return true
  if (spec.loginTexts?.length) {
    const texts = spec.loginTexts
    const controls = document.querySelectorAll<HTMLElement>("button, a, [role='button'], [role='tab']")
    if (Array.from(controls).some(control => !isHidden(control) && texts.includes(control.textContent?.trim() ?? ""))) return true
  }
  return spec.isLoggedOut?.() ?? false
}

/** Resolves an editor selector to the element that actually takes input (iframe → body). */
function editableFor(element: Element): HTMLElement | null {
  if (element instanceof HTMLIFrameElement) {
    try {
      const body = element.contentDocument?.body
      return body ?? null
    } catch {
      return null
    }
  }
  return element instanceof HTMLElement ? element : null
}

function findBody(spec: ArticleEditorSpec, title: Element | null): HTMLElement | null {
  for (const selector of spec.body) {
    const element = first([selector], document, title)
    const editable = element ? editableFor(element) : null
    if (editable) return editable
  }
  return null
}

function selectContents(element: HTMLElement): void {
  const view = element.ownerDocument.defaultView
  const selection = view?.getSelection?.()
  if (!selection) return
  try {
    const range = element.ownerDocument.createRange()
    range.selectNodeContents(element)
    selection.removeAllRanges()
    selection.addRange(range)
  } catch {
    // Selection is best effort; the editor still receives the paste.
  }
}

function dispatchInput(element: HTMLElement): void {
  const EventConstructor = element.ownerDocument.defaultView?.Event ?? Event
  element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
  element.dispatchEvent(new EventConstructor("change", { bubbles: true }))
}

function dispatchPaste(
  element: HTMLElement,
  fill: (transfer: DataTransfer) => void,
  bubbles = true
): { dispatched: boolean; prevented: boolean } {
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const ClipboardConstructor = view?.ClipboardEvent ?? globalThis.ClipboardEvent
  const TransferConstructor = view?.DataTransfer ?? globalThis.DataTransfer
  if (typeof ClipboardConstructor === "undefined" || typeof TransferConstructor === "undefined") {
    return { dispatched: false, prevented: false }
  }
  const transfer = new TransferConstructor()
  fill(transfer)
  const event = new ClipboardConstructor("paste", { bubbles, cancelable: true, clipboardData: transfer })
  const notPrevented = element.dispatchEvent(event)
  return { dispatched: true, prevented: !notPrevented || event.defaultPrevented }
}

function editorHasContent(element: HTMLElement): boolean {
  return Boolean(element.querySelector("img:not(.ProseMirror-separator), figure")) || Boolean((element.textContent ?? "").trim())
}

function execEditorCommand(element: HTMLElement, command: string): boolean {
  try {
    const owner = element.ownerDocument
    if (owner.activeElement !== element && !element.contains(owner.activeElement)) return false
    return typeof owner.execCommand === "function" && owner.execCommand(command, false)
  } catch {
    return false
  }
}

function selectAllInEditor(element: HTMLElement): void {
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const KeyboardConstructor = view?.KeyboardEvent ?? globalThis.KeyboardEvent
  const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform)
  element.focus()
  selectContents(element)
  execEditorCommand(element, "selectAll")
  if (typeof KeyboardConstructor !== "undefined") {
    element.dispatchEvent(new KeyboardConstructor("keydown", {
      key: "a",
      code: "KeyA",
      keyCode: 65,
      which: 65,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true
    } as KeyboardEventInit))
  }
  element.ownerDocument.dispatchEvent(new Event("selectionchange"))
}

function dispatchKey(element: HTMLElement, key: string, code: string, keyCode: number): void {
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const KeyboardConstructor = view?.KeyboardEvent ?? globalThis.KeyboardEvent
  if (typeof KeyboardConstructor === "undefined") return
  for (const type of ["keydown", "keyup"]) {
    element.dispatchEvent(new KeyboardConstructor(type, {
      key,
      code,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true
    } as KeyboardEventInit))
  }
}

function dispatchDeleteKeys(element: HTMLElement): void {
  dispatchKey(element, "Backspace", "Backspace", 8)
  dispatchKey(element, "Delete", "Delete", 46)
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const InputConstructor = view?.InputEvent ?? globalThis.InputEvent
  if (typeof InputConstructor !== "undefined") {
    element.dispatchEvent(new InputConstructor("beforeinput", {
      inputType: "deleteContentBackward",
      bubbles: true,
      cancelable: true
    }))
  }
}

/**
 * Clears pre-pasted upload images and any restored draft through editor-native
 * selection + delete events so ProseMirror, Slate, Quill, DraftJS and CKEditor
 * keep their internal document model in sync without leaving duplicate nodes.
 */
async function clearRichBody(element: HTMLElement): Promise<void> {
  const settle = Math.min(80, pasteSettleMs)
  for (let attempt = 0; attempt < 3 && editorHasContent(element); attempt++) {
    selectAllInEditor(element)
    await sleep(settle)
    // Send Backspace first while ProseMirror/TipTap still holds AllSelection
    // from Mod+A so image NodeViews at index 0 are deleted atomically.
    dispatchKey(element, "Backspace", "Backspace", 8)
    await sleep(settle)
    if (editorHasContent(element)) {
      selectAllInEditor(element)
      await sleep(settle)
      const deleted = execEditorCommand(element, "delete")
      if (!deleted || editorHasContent(element)) dispatchDeleteKeys(element)
      await sleep(settle)
    }
  }
}

function textProbe(html: string, fallback: string): string {
  const plain = (platformPlainText(html) || fallback).replace(/\s+/g, "")
  return Array.from(plain).slice(0, 8).join("")
}

/**
 * Replaces the editor contents with HTML. Same-document editors are cleared
 * first (removing pre-pasted upload images or restored drafts), then receive
 * the HTML through their own paste handler (which keeps their document model in
 * sync); some handlers finish asynchronously, so wait before falling back to a
 * direct DOM write to avoid inserting the body twice. UEditor iframe bodies
 * keep their model in the DOM and are written directly.
 */
export async function fillRichBody(
  element: HTMLElement,
  html: string,
  textFallback: string,
  options: { pasteBubbles?: boolean } = {}
): Promise<void> {
  const safeHtml = sanitizePlatformHtml(html)
  const probe = textProbe(safeHtml, textFallback)
  const expectedImages = (safeHtml.match(/<img\b/gi) ?? []).length
  const filled = () => probe
    ? (element.textContent ?? "").replace(/\s+/g, "").includes(probe)
    : expectedImages > 0 && element.querySelectorAll("img").length >= expectedImages
  element.focus()
  if (element.ownerDocument === document) {
    if (editorHasContent(element)) {
      await clearRichBody(element)
    }
    if (editorHasContent(element)) {
      selectAllInEditor(element)
      await sleep(Math.min(80, pasteSettleMs))
    } else {
      element.focus()
    }
    const pasted = dispatchPaste(element, transfer => {
      transfer.setData("text/html", safeHtml)
      transfer.setData("text/plain", platformPlainText(safeHtml) || textFallback)
    }, options.pasteBubbles ?? true)
    if (pasted.dispatched) {
      const waitMs = pasted.prevented ? pasteSettleMs : Math.min(300, pasteSettleMs)
      await waitFor(() => filled() || null, waitMs, 100)
    }
  }
  if (!filled()) element.innerHTML = safeHtml
  dispatchInput(element)
}

/** Fills a title that may be an input, a textarea or a contenteditable block. */
export function fillTitleControl(element: HTMLElement, title: string, options: { pasteBubbles?: boolean } = {}): void {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    fillTextControl(element, title)
    return
  }
  element.focus()
  selectContents(element)
  dispatchPaste(element, transfer => transfer.setData("text/plain", title), options.pasteBubbles ?? true)
  if ((element.textContent ?? "").trim() !== title) element.textContent = title
  dispatchInput(element)
}

function dataUrlToFile(dataUrl: string, asset: PublishAssetV1): File {
  const [header, payload = ""] = dataUrl.split(",", 2)
  const binary = (header ?? "").includes(";base64") ? atob(payload) : decodeURIComponent(payload)
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
  return new File([bytes], asset.fileName, { type: asset.mimeType })
}

function remoteImages(root: ParentNode): Set<string> {
  return new Set(Array.from(root.querySelectorAll<HTMLImageElement>("img"))
    .filter(image => !image.classList.contains("ProseMirror-separator"))
    .map(image => image.currentSrc || image.src)
    .filter(url => /^https?:\/\//i.test(url)))
}

function imageRoots(editor: HTMLElement, editorOnly = false): ParentNode[] {
  if (editorOnly) return [editor]
  return editor.ownerDocument === document ? [document] : [document, editor.ownerDocument]
}

function snapshotImages(editor: HTMLElement, editorOnly = false): Set<string> {
  const urls = new Set<string>()
  for (const root of imageRoots(editor, editorOnly)) for (const url of remoteImages(root)) urls.add(url)
  return urls
}

async function waitForNewImage(
  editor: HTMLElement,
  previous: ReadonlySet<string>,
  options: { filter?: (url: string) => boolean; editorOnly?: boolean } = {}
): Promise<string | null> {
  return waitFor(() => {
    for (const root of imageRoots(editor, options.editorOnly)) {
      const added = Array.from(remoteImages(root)).find(url => !previous.has(url) && (!options.filter || options.filter(url)))
      if (added) return added
    }
    return null
  }, imageTimeoutMs, 200)
}

function dispatchDrop(element: HTMLElement, file: File): boolean {
  const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const TransferConstructor = view?.DataTransfer ?? globalThis.DataTransfer
  if (typeof TransferConstructor === "undefined") return false
  const transfer = new TransferConstructor()
  transfer.items.add(file)
  const EventConstructor = view?.DragEvent ?? globalThis.DragEvent ?? view?.Event ?? Event
  for (const type of ["dragenter", "dragover", "drop"]) {
    const event = typeof (view?.DragEvent ?? globalThis.DragEvent) !== "undefined"
      ? new EventConstructor(type, { bubbles: true, cancelable: true, dataTransfer: transfer } as DragEventInit)
      : Object.assign(new EventConstructor(type, { bubbles: true, cancelable: true }), { dataTransfer: transfer })
    element.dispatchEvent(event)
  }
  return true
}

async function uploadThroughEditor(
  spec: ArticleEditorSpec,
  editor: HTMLElement,
  context: PrepareDraftContext,
  asset: PublishAssetV1
): Promise<string | null> {
  if (spec.uploadImage) {
    const previous = snapshotImages(editor)
    const file = dataUrlToFile(await context.getAssetData(asset), asset)
    if (await spec.uploadImage(file)) {
      const url = await waitForNewImage(editor, previous, { filter: spec.uploadedImageFilter })
      if (url) return url
    }
  }
  if (spec.imageInputs?.length) {
    let input = first<HTMLInputElement>(spec.imageInputs)
    if (!input && spec.imageTriggers?.length) {
      if (safeClick(first<HTMLElement>(spec.imageTriggers))) {
        input = await waitFor(() => first<HTMLInputElement>(spec.imageInputs!), 3_000, 150)
      }
    }
    if (input) {
      const previous = snapshotImages(editor)
      const transfer = new DataTransfer()
      transfer.items.add(dataUrlToFile(await context.getAssetData(asset), asset))
      input.files = transfer.files
      input.dispatchEvent(new Event("change", { bubbles: true }))
      input.dispatchEvent(new Event("input", { bubbles: true }))
      const url = await waitForNewImage(editor, previous, { filter: spec.uploadedImageFilter })
      if (url) return url
    }
  }
  if (spec.pasteImages) {
    const previous = snapshotImages(editor, true)
    const file = dataUrlToFile(await context.getAssetData(asset), asset)
    editor.focus()
    const pasted = dispatchPaste(editor, transfer => transfer.items.add(file), spec.pasteBubbles ?? true)
    if (pasted.dispatched) {
      const url = await waitForNewImage(editor, previous, { filter: spec.uploadedImageFilter, editorOnly: true })
      if (url) {
        await sleep(Math.min(150, pasteSettleMs))
        return url
      }
    }
  }
  if (spec.dropImages) {
    const previous = snapshotImages(editor, true)
    const file = dataUrlToFile(await context.getAssetData(asset), asset)
    editor.focus()
    if (dispatchDrop(editor, file)) {
      const url = await waitForNewImage(editor, previous, { filter: spec.uploadedImageFilter, editorOnly: true })
      if (url) {
        await sleep(Math.min(150, pasteSettleMs))
        return url
      }
    }
  }
  return null
}

function localImageLabel(src: string, alt: string): string {
  const cleaned = src.split(/[?#]/, 1)[0] ?? ""
  const base = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? ""
  return base || alt.trim() || "未解析本地图片"
}

type InlineImage = { asset: PublishAssetV1; marker: string }

/** Replaces every body image with its own numbered placeholder paragraph, in document order. */
function withInlineMarkers(html: string, assets: readonly PublishAssetV1[]): { html: string; images: InlineImage[] } {
  const byId = new Map(assets.map(asset => [asset.id, asset]))
  const parsed = new DOMParser().parseFromString(html, "text/html")
  const images: InlineImage[] = []
  for (const image of Array.from(parsed.images)) {
    const match = /^wesight-asset:\/\/([^?#]+)/.exec((image.getAttribute("src") ?? "").trim())
    const asset = match?.[1] ? byId.get(match[1]) : undefined
    if (!asset) continue
    const marker = `［图片 ${images.length + 1}：${asset.fileName}，请在此处手动插入］`
    images.push({ asset, marker })
    const note = parsed.createElement("p")
    note.textContent = marker
    image.replaceWith(note)
  }
  return { html: parsed.body.innerHTML, images }
}

function inlineMarkdown(markdown: string, images: readonly InlineImage[]): string {
  let result = markdown
  for (const { asset, marker } of images) {
    result = result.replace(new RegExp(`!\\[[^\\]]*\\]\\(wesight-asset://${asset.id}\\)`), marker)
  }
  return result
}

function findTextRange(root: HTMLElement, text: string): Range | null {
  const owner = root.ownerDocument
  const walker = owner.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = (node.textContent ?? "").indexOf(text)
    if (index < 0) continue
    const range = owner.createRange()
    range.setStart(node, index)
    range.setEnd(node, index + text.length)
    return range
  }
  return null
}

function selectRange(root: HTMLElement, range: Range): void {
  root.focus()
  const selection = root.ownerDocument.defaultView?.getSelection?.()
  selection?.removeAllRanges()
  selection?.addRange(range)
  root.ownerDocument.dispatchEvent(new Event("selectionchange"))
}

/** Removes a placeholder the editor left behind after inserting the image next to it. */
function removeMarker(root: HTMLElement, marker: string): void {
  const range = findTextRange(root, marker)
  if (!range) return
  selectRange(root, range)
  if (!execEditorCommand(root, "delete")) range.deleteContents()
}

/**
 * Pastes each image file over its placeholder. A placeholder whose upload fails is
 * left in place, so the user still sees where the image belongs.
 */
async function pasteImagesInline(
  spec: ArticleEditorSpec,
  body: HTMLElement,
  context: PrepareDraftContext,
  images: readonly InlineImage[]
): Promise<number> {
  let failed = 0
  for (const { asset, marker } of images) {
    const range = findTextRange(body, marker)
    let url: string | null = null
    if (range) {
      try {
        selectRange(body, range)
        await sleep(Math.min(100, pasteSettleMs))
        const previous = snapshotImages(body, true)
        const file = dataUrlToFile(await context.getAssetData(asset), asset)
        const pasted = dispatchPaste(body, transfer => transfer.items.add(file), spec.pasteBubbles ?? true)
        if (pasted.dispatched) url = await waitForNewImage(body, previous, { filter: spec.uploadedImageFilter, editorOnly: true })
      } catch {
        url = null
      }
    }
    if (url) {
      await sleep(Math.min(150, pasteSettleMs))
      removeMarker(body, marker)
      context.uploadProgress?.complete(asset)
    } else {
      failed += 1
      context.uploadProgress?.skip?.(asset)
    }
  }
  return failed
}

function withPlaceholders(html: string, missing: ReadonlyMap<string, PublishAssetV1>): string {
  if (!missing.size && !/<img\b/i.test(html)) return html
  const parsed = new DOMParser().parseFromString(html, "text/html")
  for (const image of Array.from(parsed.images)) {
    const src = (image.getAttribute("src") ?? "").trim()
    const match = /^wesight-asset:\/\/([^?#]+)/.exec(src)
    if (match?.[1]) {
      const asset = missing.get(match[1])
      if (!asset) continue
      const note = parsed.createElement("p")
      note.textContent = `［图片：${asset.fileName}，请在此处手动插入］`
      image.replaceWith(note)
      continue
    }
    if (/^(?:https?:|data:image\/)/i.test(src)) continue
    // Replace unresolved local/relative <img> tags (e.g. missing asset files)
    // with text placeholders so editors like Dayu UEditor do not emit paste-failure banners.
    const note = parsed.createElement("p")
    note.textContent = `［图片：${localImageLabel(src, image.getAttribute("alt") ?? "")}，请在此处手动插入］`
    image.replaceWith(note)
  }
  return parsed.body.innerHTML
}

function markdownPlaceholders(markdown: string, missing: ReadonlyMap<string, PublishAssetV1>): string {
  let result = markdown
  for (const [id, asset] of missing) {
    result = result.replace(new RegExp(`!\\[[^\\]]*\\]\\(wesight-asset://${id}\\)`, "g"), `［图片：${asset.fileName}，请在此处手动插入］`)
  }
  return result
}

function pressEnter(element: HTMLElement): void {
  const KeyboardConstructor = element.ownerDocument.defaultView?.KeyboardEvent ?? KeyboardEvent
  for (const type of ["keydown", "keypress", "keyup"]) {
    element.dispatchEvent(new KeyboardConstructor(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true } as KeyboardEventInit))
  }
}

async function fillTags(spec: ArticleEditorSpec, tags: readonly string[], label: string): Promise<string[]> {
  if (!tags.length) return []
  const input = spec.tags ? first<HTMLInputElement>(spec.tags) : null
  if (!input) return [`标签（${tags.join("、")}）请在${label}编辑页手动添加`]
  for (const tag of tags) {
    fillTextControl(input, tag)
    pressEnter(input)
    await sleep(50)
  }
  return [`已尝试填写标签：${tags.join("、")}，请确认平台已识别`]
}

async function fillCover(spec: ArticleEditorSpec, context: PrepareDraftContext, label: string): Promise<string[]> {
  const coverId = context.task.article.coverAssetId
  const cover = coverId ? context.task.assets.find(asset => asset.id === coverId) : undefined
  if (!cover) return []
  const input = spec.coverInputs ? first<HTMLInputElement>(spec.coverInputs) : null
  if (!input) return [`封面“${cover.fileName}”请在${label}编辑页手动上传`]
  const transfer = new DataTransfer()
  transfer.items.add(dataUrlToFile(await context.getAssetData(cover), cover))
  input.files = transfer.files
  input.dispatchEvent(new Event("change", { bubbles: true }))
  input.dispatchEvent(new Event("input", { bubbles: true }))
  if (spec.coverConfirmText) {
    const targetText = spec.coverConfirmText
    const confirm = await waitFor(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLElement>("button, [role='button']"))
      return buttons.find(button => !isHidden(button)
        && !(button instanceof HTMLButtonElement && button.disabled)
        && button.textContent?.trim() === targetText) ?? null
    }, Math.min(5_000, imageTimeoutMs), 150)
    if (confirm && safeClick(confirm)) {
      return [`已自动上传并确认封面“${cover.fileName}”`]
    }
  }
  return [`已选择封面“${cover.fileName}”，如出现裁剪框请手动确认`]
}

async function prepareArticleDraft(spec: ArticleEditorSpec, context: PrepareDraftContext): Promise<PrepareDraftResult> {
  const config = PLATFORM_CONFIG[spec.id]
  const early = await spec.beforeFill?.(context)
  if (early) return early

  const timeout = spec.editorTimeoutMs ?? 20_000
  const title = await waitFor(() => first<HTMLElement>(spec.title), timeout)
  if (!title) {
    if (spec.missingEditorMessage) throw new Error(spec.missingEditorMessage)
    throw new PlatformPageChangedError(config.label, "标题输入框")
  }
  const body = await waitFor(() => findBody(spec, title), timeout)
  if (!body) {
    if (spec.missingEditorMessage) throw new Error(spec.missingEditorMessage)
    throw new PlatformPageChangedError(config.label, "正文编辑器")
  }

  const warnings: string[] = []
  const limited = truncateTitle(context.task.article.title, config.titleLimit)
  if (limited.truncated) warnings.push(`标题超过${config.shortLabel}上限，已按 ${config.titleLimit} 个字符填充`)

  const assets = referencedAssets(context)
  if (spec.inlinePasteImages && assets.length) {
    const inline = withInlineMarkers(context.task.article.html, assets)
    const sanitized = sanitizePlatformHtml(withPlaceholders(inline.html, new Map()))
    const html = spec.prepareHtml ? spec.prepareHtml(sanitized) : sanitized
    fillTitleControl(title, limited.title, { pasteBubbles: spec.pasteBubbles })
    await fillRichBody(body, html, inlineMarkdown(context.task.article.markdown, inline.images), { pasteBubbles: spec.pasteBubbles })
    context.reportProgress?.(`正在通过${config.shortLabel}编辑器上传图片`)
    const failed = await pasteImagesInline(spec, body, context, inline.images)
    if (failed) {
      warnings.push(`${failed} 张正文图片未能通过${config.shortLabel}编辑器上传，已在正文中留下“［图片 N：…］”占位，请手动插入`)
    }
    warnings.push(...await finishArticleDraft(spec, context, config))
    return { draftUrl: location.href, warnings }
  }

  const urls = new Map<string, string>()
  const missing = new Map<string, PublishAssetV1>()
  if (assets.length) {
    // Clear any pre-existing autosaved draft (including stale images) before pre-uploading.
    if (body.ownerDocument === document && (spec.pasteImages || spec.dropImages) && editorHasContent(body)) {
      await clearRichBody(body)
    }
    context.reportProgress?.(`正在通过${config.shortLabel}编辑器上传图片`)
  }
  for (const asset of assets) {
    let url: string | null = null
    if (spec.uploadImage || urls.size > 0 || missing.size === 0) {
      try {
        url = await uploadThroughEditor(spec, body, context, asset)
      } catch {
        url = null
      }
    }
    if (url) {
      urls.set(asset.id, url)
      context.uploadProgress?.complete(asset)
    } else {
      missing.set(asset.id, asset)
      context.uploadProgress?.skip?.(asset)
    }
  }
  if (missing.size) {
    warnings.push(`${missing.size} 张正文图片未能通过${config.shortLabel}编辑器上传，已在正文中留下“［图片：…］”占位，请手动插入`)
  }

  const sanitized = sanitizePlatformHtml(replaceAssetTokens(withPlaceholders(context.task.article.html, missing), urls))
  const html = spec.prepareHtml ? spec.prepareHtml(sanitized) : sanitized
  const markdown = replaceAssetTokens(markdownPlaceholders(context.task.article.markdown, missing), urls)
  fillTitleControl(title, limited.title, { pasteBubbles: spec.pasteBubbles })
  await fillRichBody(body, html, markdown, { pasteBubbles: spec.pasteBubbles })
  warnings.push(...await finishArticleDraft(spec, context, config))
  return { draftUrl: location.href, warnings }
}

/** Digest, tags, cover and the standing reminders, shared by both body-filling paths. */
async function finishArticleDraft(
  spec: ArticleEditorSpec,
  context: PrepareDraftContext,
  config: (typeof PLATFORM_CONFIG)[ArticleMediaId]
): Promise<string[]> {
  const warnings: string[] = []
  const digest = context.task.article.digest.trim()
  if (digest) {
    const digestControl = spec.digest ? first<HTMLInputElement | HTMLTextAreaElement>(spec.digest) : null
    if (digestControl) fillTextControl(digestControl, digest)
    else warnings.push(`摘要请在${config.shortLabel}编辑页手动填写`)
  }
  warnings.push(...await fillTags(spec, context.task.article.tags, config.shortLabel))
  warnings.push(...await fillCover(spec, context, config.shortLabel))
  if (context.task.article.original !== false) warnings.push(`原创声明请在${config.shortLabel}编辑页手动确认`)
  warnings.push(...spec.notes)
  return warnings
}

export function createArticleAdapter(spec: ArticleEditorSpec): PlatformAdapter {
  const config = PLATFORM_CONFIG[spec.id]
  const prepare = (context: PrepareDraftContext) => prepareArticleDraft(spec, context)
  return {
    id: spec.id,
    title: config.label,
    editorUrl: config.editorUrl,
    titleLimit: config.titleLimit,
    async detectAccount(): Promise<AccountDetection> {
      return articleLoggedOut(spec) ? { loggedIn: false, message: spec.loginMessage } : { loggedIn: true }
    },
    prepareDraft: prepare,
    retry: prepare,
    dispose() {}
  }
}
