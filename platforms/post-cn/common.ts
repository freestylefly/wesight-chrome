import { noteSelector } from "~lib/page-trace"
import { postAssetFile, postVideoAsset } from "~lib/post-media"
import type { POST_CN_PLATFORMS } from "~platforms/catalog/post-cn"
import { PLATFORM_CONFIG } from "~platforms/config"
import { fillEditable, fillTextControl, loginPageDetected } from "~platforms/dom"
import { PlatformPageChangedError, type PlatformAdapter, type PrepareDraftContext, type PrepareDraftResult } from "~platforms/types"
import type { PublishAssetV1 } from "~types/protocol"

export type PostCnPlatformId = (typeof POST_CN_PLATFORMS)[number]["id"]

/**
 * Declarative description of one 国内动态 composer. Every selector here is
 * semantic (placeholder, aria, role, button text) so it survives hashed class
 * renames; the ones not yet checked against the live page are listed in the
 * batch hand-over note.
 */
export interface PostCnSpec {
  id: PostCnPlatformId
  /** Name used in user-facing messages, e.g. "知乎想法". */
  name: string
  /** Site name used in login messages, e.g. "知乎". */
  site: string
  editor: string[]
  /** Title field selectors. Omitted when the composer has no title. */
  title?: string[]
  titleLimit?: number
  /** Optional dismiss button selectors for onboarding/guide modals that block the composer. */
  dismissSelectors?: string[]
  /** Optional CSS selectors clicked to expand a collapsed composer. */
  composerTriggers?: string[]
  /** Visible texts of buttons that open a collapsed composer. */
  composerLabels?: string[]
  /** Visible texts of the tab that switches the page to image-text mode. */
  modeLabels?: string[]
  /** Image file input selectors. Omitted when images cannot be added automatically. */
  imageInput?: string[]
  /** Clickable toolbar triggers that lazily mount `imageInput`. */
  imageTriggers?: string[]
  /** Dropzone selectors that accept DragEvent("drop") with image files. */
  dropZone?: string[]
  /** Visible dropzone text pattern (matches innermost visible element) when class names are hashed. */
  dropZoneText?: RegExp
  /** Fall back to dropping image files onto `dropZone` (or editor) when no file input is mounted. */
  dropImages?: boolean
  /** Prefer `dropZone` over `imageInput` when a visible dropzone is present (e.g. React dropzones whose hidden input ignores synthetic change). */
  preferDrop?: boolean
  /** Fall back to pasting image files into the editor when no file input is mounted. */
  pasteImages?: boolean
  /** The text editor only appears after images are chosen (e.g. 抖音图文). */
  imagesFirst?: boolean
  /** The platform rejects image-text posts without at least one image. */
  requiresImages?: boolean
  /** How tags are written into the body: "#话题", "#话题#", or not at all (warning). */
  topics: "hash" | "hash-pair" | "none"
  /** Body text that only appears on the login wall. */
  loginText?: RegExp
  /** Selectors whose visible presence indicates a login wall (e.g. cross-origin login iframe). */
  loginSelectors?: string[]
  /** Optional settle wait (ms) after editor mounts to catch async login modals before filling. */
  authSettleMs?: number
  textLimit?: number
}

const IMAGE_FAILURE = /(?:上传失败|图片失败|重试上传|格式不支持|图片过大|超出.{0,6}限制)/
const LOGIN_MODAL_SELECTORS = [
  "dialog[open]",
  "[role='dialog']",
  "[aria-modal='true']",
  "[class*='modal' i]",
  "[class*='dialog' i]",
  "[class*='popup' i]",
  "[class*='drawer' i]",
  "[class*='overlay' i]",
  "[class*='mask' i]",
  "[class*='login' i]",
  "[class*='auth' i]",
  "[class*='passport' i]"
].join(", ")
const LOGIN_MODAL_TEXT = /(?:扫码(?:快捷)?登录|扫描二维码登录|手机(?:号)?登录|验证码登录|密码登录|短信登录|微信扫码登录|登录\s*[/|／]\s*注册|账号登录|账密登录|请先登录|立即登录)/
const STRONG_LOGIN_WALL = /(?:登录\s*[/|／]\s*注册|扫码(?:快捷)?登录|扫描二维码登录)/
const STRONG_LOGIN_METHOD = /(?:验证码登录|密码登录|手机(?:号)?登录|短信登录|微信扫码登录)/
export const IMAGE_INPUTS = [
  "input[type='file'][accept*='image']",
  "input[type='file'][accept*='.jpg']",
  "input[type='file'][accept*='.jpeg']",
  "input[type='file'][accept*='.png']",
  "input[type='file'][accept*='webp']",
  "input[type='file']:not([accept*='video']):not([accept*='.mp4'])"
]
/** Final-action labels the adapters must never click, whatever a spec says. */
const FINAL_ACTIONS = new Set(["发布", "发表", "发送", "提交", "立即发布", "发布动态", "发布作品", "发布想法", "发布沸点","发布笔记", "确认发布", "发微头条", "发广播"])

export function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, milliseconds))
}

export function visible(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (current instanceof HTMLElement && current.hidden) return false
    if (current.getAttribute("aria-hidden") === "true") return false
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (style?.display === "none" || style?.visibility === "hidden") return false
  }
  return true
}

function compact(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, "").trim()
}

export function findAction(labels: readonly string[], root: ParentNode = document): HTMLElement | null {
  const candidates = root.querySelectorAll<HTMLElement>("button, a, [role='button'], [role='tab'], [tabindex], label, span, div")
  // Prefer the innermost element so a wrapper whose text happens to equal the label is not clicked.
  const matches = Array.from(candidates).filter(element => visible(element) && !isFinalAction(element) && labels.some(label => (
    compact(element.textContent) === compact(label) || element.getAttribute("aria-label") === label
  )))
  return matches.find(element => !matches.some(other => other !== element && element.contains(other))) ?? null
}

/** Whether an element is a final publish control. Mode tabs such as 抖音“发布图文” are role=tab, not buttons. */
export function isFinalAction(element: Element): boolean {
  if (element.getAttribute("role") === "tab" || element.closest("[role='tablist']")) return false
  return FINAL_ACTIONS.has(compact(element.textContent)) || FINAL_ACTIONS.has(element.getAttribute("aria-label") ?? "")
}

function queryAllInShadow<T extends Element>(selector: string, root: ParentNode = document): T[] {
  const results: T[] = []
  const visit = (node: ParentNode) => {
    for (const element of Array.from(node.querySelectorAll("*"))) {
      const shadow = element.shadowRoot
      if (!shadow) continue
      try {
        results.push(...Array.from(shadow.querySelectorAll<T>(selector)))
      } catch {
        // Ignore invalid selectors.
      }
      visit(shadow)
    }
  }
  visit(root)
  return results
}

function queryAll<T extends Element>(selector: string): T[] {
  let light: T[] = []
  try {
    light = Array.from(document.querySelectorAll<T>(selector))
  } catch {
    return []
  }
  return light.length ? light : queryAllInShadow<T>(selector)
}

function firstVisible<T extends Element>(selectors: readonly string[]): T | null {
  for (const selector of selectors) {
    const match = queryAll<T>(selector).find(visible)
    if (match) {
      noteSelector(selector)
      return match
    }
  }
  return null
}

async function waitForVisible<T extends Element>(selectors: readonly string[], timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = firstVisible<T>(selectors)
    if (found || Date.now() >= deadline) return found
    await delay(200)
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

export function composerHtml(content: string): string {
  return `<p>${escapeHtml(content.replace(/\r\n?/g, "\n")).replace(/\n/g, "<br>")}</p>`
}

type TextControl = HTMLInputElement | HTMLTextAreaElement | HTMLElement

function controlText(element: TextControl): string {
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent ?? ""
}

function hasEditableContent(element: Element): boolean {
  return Boolean((element.textContent ?? "").replace(/[\s\u200B\uFEFF]+/g, "")) || Boolean(element.querySelector("img"))
}

function selectAllContents(element: HTMLElement): Range | null {
  const doc = element.ownerDocument
  const selection = doc.getSelection()
  if (!selection) return null
  const range = doc.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
  return range
}

function clearEditable(element: HTMLElement): void {
  if (!hasEditableContent(element)) return
  const doc = element.ownerDocument
  element.focus()
  const range = selectAllContents(element)
  if (doc.activeElement === element && typeof doc.execCommand === "function") {
    try {
      doc.execCommand("selectAll", false)
      doc.execCommand("delete", false)
    } catch {
      // Fall through to manual clearing when execCommand is unavailable or blocked.
    }
  }
  if (hasEditableContent(element)) {
    const fallbackRange = selectAllContents(element) ?? range
    if (typeof InputEvent !== "undefined") {
      element.dispatchEvent(new InputEvent("beforeinput", {
        inputType: "deleteContentBackward",
        bubbles: true,
        cancelable: true
      }))
    }
    if (hasEditableContent(element)) {
      fallbackRange?.deleteContents()
      const EventConstructor = doc.defaultView?.Event ?? Event
      element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
    }
  }
}

export function fillControl(element: TextControl, content: string): void {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    fillTextControl(element, content)
    return
  }
  clearEditable(element)
  element.focus()
  selectAllContents(element)
  fillEditable(element, composerHtml(content), content)
  element.ownerDocument.getSelection()?.removeAllRanges()
}

async function clearEditableAsync(element: HTMLElement): Promise<void> {
  if (!hasEditableContent(element)) return
  const doc = element.ownerDocument
  const EventConstructor = doc.defaultView?.Event ?? Event
  const KeyboardConstructor = doc.defaultView?.KeyboardEvent ?? KeyboardEvent

  for (let attempt = 0; attempt < 3 && hasEditableContent(element); attempt += 1) {
    element.focus()
    const range = selectAllContents(element)
    doc.dispatchEvent(new EventConstructor("selectionchange"))
    if (typeof doc.execCommand === "function") {
      try {
        doc.execCommand("selectAll", false)
      } catch {
        // Ignore when execCommand is unavailable.
      }
    }
    if (typeof KeyboardConstructor !== "undefined" && attempt > 0) {
      for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
        element.dispatchEvent(new KeyboardConstructor("keydown", {
          key: "a",
          code: "KeyA",
          keyCode: 65,
          which: 65,
          bubbles: true,
          cancelable: true,
          ...mod
        }))
      }
    }
    await delay(80)

    if (typeof doc.execCommand === "function") {
      try {
        doc.execCommand("delete", false)
      } catch {
        // Fall through to cut/beforeinput/Backspace deletion.
      }
    }
    await delay(100)
    if (!hasEditableContent(element)) break

    selectAllContents(element)
    doc.dispatchEvent(new EventConstructor("selectionchange"))
    await delay(60)

    if (typeof ClipboardEvent !== "undefined" && typeof DataTransfer !== "undefined") {
      element.dispatchEvent(new ClipboardEvent("cut", {
        bubbles: true,
        cancelable: true,
        clipboardData: new DataTransfer()
      }))
      await delay(100)
    }
    if (!hasEditableContent(element)) break

    if (typeof InputEvent !== "undefined") {
      element.dispatchEvent(new InputEvent("beforeinput", {
        inputType: "deleteContentBackward",
        bubbles: true,
        cancelable: true
      }))
    }
    if (hasEditableContent(element) && typeof KeyboardConstructor !== "undefined") {
      element.dispatchEvent(new KeyboardConstructor("keydown", {
        key: "Backspace",
        code: "Backspace",
        keyCode: 8,
        which: 8,
        bubbles: true,
        cancelable: true
      }))
      element.dispatchEvent(new KeyboardConstructor("keyup", {
        key: "Backspace",
        code: "Backspace",
        keyCode: 8,
        which: 8,
        bubbles: true,
        cancelable: true
      }))
    }
    await delay(100)
    if (!hasEditableContent(element)) break

    if (attempt === 2) {
      const fallbackRange = selectAllContents(element) ?? range
      fallbackRange?.deleteContents()
      if (hasEditableContent(element)) element.innerHTML = ""
      if (typeof InputEvent !== "undefined") {
        element.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }))
      }
      element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
      await delay(120)
    }
  }
}

/** Asynchronously clears any auto-restored draft in a contenteditable editor and fills new content without duplicating. */
export async function fillControlAsync(element: TextControl, content: string): Promise<void> {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    fillTextControl(element, content)
    return
  }
  await clearEditableAsync(element)
  if (compact(controlText(element)) === compact(content) && !element.querySelector("img")) {
    return
  }
  element.focus()
  selectAllContents(element)
  const doc = element.ownerDocument
  const EventConstructor = doc.defaultView?.Event ?? Event
  doc.dispatchEvent(new EventConstructor("selectionchange"))
  if (hasEditableContent(element)) await delay(60)

  const html = composerHtml(content)
  let pasteHandled = false
  if (typeof ClipboardEvent !== "undefined" && typeof DataTransfer !== "undefined") {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/html", html)
    clipboardData.setData("text/plain", content)
    const pasteEvent = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData })
    pasteHandled = !element.dispatchEvent(pasteEvent)
  }

  const expected = compact(content).slice(0, 16)
  if (pasteHandled && expected) {
    const deadline = Date.now() + 800
    while (Date.now() < deadline && !compact(controlText(element)).includes(expected)) {
      await delay(80)
    }
  } else if (!hasEditableContent(element)) {
    await delay(80)
  }
  if (!hasEditableContent(element)) {
    if (typeof doc.execCommand === "function") {
      try {
        doc.execCommand("insertText", false, content)
      } catch {
        // Ignore and fall back to innerHTML.
      }
    }
    if (!hasEditableContent(element)) {
      element.innerHTML = html
    }
  }
  element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
  element.dispatchEvent(new EventConstructor("change", { bubbles: true }))
  doc.getSelection()?.removeAllRanges()
}

/** Body text for a post: Markdown image tokens are dropped because images go through the uploader. */
export function postBody(markdown: string): string {
  return markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\n{3,}/g, "\n\n").trim()
}

/** Dynamic drafts send "动态" when the user left the title empty. */
export function meaningfulTitle(title: string): string {
  const trimmed = title.trim()
  return trimmed === "动态" ? "" : trimmed
}

export function topicText(tags: readonly string[], style: PostCnSpec["topics"]): string {
  const names = tags.map(tag => tag.replace(/^#+|#+$/g, "").trim()).filter(Boolean)
  if (style === "none" || !names.length) return ""
  return names.map(name => style === "hash" ? `#${name}` : `#${name}#`).join(" ")
}

function imageAssets(context: PrepareDraftContext): PublishAssetV1[] {
  return context.task.assets.filter(asset => asset.mimeType.startsWith("image/"))
}

function parentOrHost(element: Element): Element | null {
  if (element.parentElement) return element.parentElement
  const root = element.getRootNode()
  return typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? root.host : null
}

/** The smallest ancestor of the upload control that also holds the editor, so feed images stay out of the count. */
export function uploadRoot(control: Element, editor: Element | null): ParentNode {
  if (editor) {
    for (let ancestor = parentOrHost(control); ancestor; ancestor = parentOrHost(ancestor)) {
      if (ancestor.contains(editor)) return ancestor
    }
  }
  return control.closest("form, [role='dialog']") ?? parentOrHost(control) ?? document
}

interface ImageSnapshot {
  count: number
  srcs: Set<string>
}

function extractBackgroundImageUrl(element: Element): string {
  if (!(element instanceof HTMLElement)) return ""
  const inline = element.style.backgroundImage || element.style.background
  const raw = inline && inline !== "none"
    ? inline
    : (element.ownerDocument.defaultView?.getComputedStyle(element)?.backgroundImage ?? "")
  if (!raw || raw === "none") return ""
  const match = /url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(raw)
  const url = match?.[1]?.trim() ?? ""
  return /^(?:https?:|blob:|data:image\/|\/\/)/i.test(url) ? url : ""
}

function visibleMediaSources(root: ParentNode): string[] {
  const scope = root instanceof Node && !root.isConnected ? document : root
  const sources: string[] = []
  for (const image of Array.from(scope.querySelectorAll<HTMLImageElement>("img"))) {
    if (!visible(image)) continue
    const src = image.getAttribute("src")?.trim() ?? ""
    if (src) sources.push(`img:${src}`)
  }
  for (const element of Array.from(scope.querySelectorAll<HTMLElement>("[style*='background-image'], [style*='background:']"))) {
    if (!visible(element) || element.querySelector("img[src]")) continue
    const url = extractBackgroundImageUrl(element)
    if (url) sources.push(`bg:${url}`)
  }
  return sources
}

function snapshotImages(root: ParentNode): ImageSnapshot {
  const sources = visibleMediaSources(root)
  return {
    count: sources.length,
    srcs: new Set(sources)
  }
}

function addedPreviewCount(root: ParentNode, baseline: ImageSnapshot): number {
  const sources = visibleMediaSources(root)
  const byNewSrc = sources.filter(src => !baseline.srcs.has(src)).length
  return Math.max(byNewSrc, sources.length - baseline.count)
}

export function previewCount(root: ParentNode): number {
  return visibleMediaSources(root).length
}

function failureText(root: ParentNode): string | null {
  const scope = root instanceof Node && !root.isConnected ? document : root
  const nodes = [scope, ...Array.from(scope.querySelectorAll("[role='alert']"))]
  for (const node of nodes) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim()
    if (IMAGE_FAILURE.test(text)) return text.slice(0, 160)
  }
  return null
}

function visibleOverlay(element: Element): boolean {
  if (!visible(element)) return false
  for (let current: Element | null = element; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (style?.opacity === "0" || style?.pointerEvents === "none") return false
  }
  return true
}

/** Detects a visible login modal/overlay even when an editor remains rendered in the DOM behind it. */
export function hasVisibleLoginModal(loginText?: RegExp, editor: Element | null = null): boolean {
  const candidates = new Set<Element>(document.querySelectorAll(LOGIN_MODAL_SELECTORS))
  const containers: Array<Element | null> = [
    document.body,
    document.querySelector("#app"),
    document.querySelector("#root"),
    document.querySelector("#__next"),
    document.querySelector("#__nuxt"),
    document.querySelector("#__layout")
  ]
  for (const container of containers) {
    if (!container) continue
    for (const child of Array.from(container.children)) {
      const position = child.ownerDocument.defaultView?.getComputedStyle(child)?.position
      if (position === "fixed") candidates.add(child)
    }
  }
  const matchesLogin = (text: string) => LOGIN_MODAL_TEXT.test(text) || Boolean(loginText?.test(text))
  for (const candidate of candidates) {
    if (candidate === document.body || candidate === document.documentElement) continue
    if (editor && (candidate === editor || candidate.contains(editor))) continue
    if (!visibleOverlay(candidate)) continue
    const text = (candidate.textContent ?? "").replace(/\s+/g, " ").trim()
    if (!text || text.length > 2000) continue
    if (matchesLogin(text)) return true
  }
  // Class-name-agnostic fallback (e.g. Nuxt/Vue hashed modals nested arbitrarily deep):
  // if the page body shows strong login wall text, check whether any fixed/high-z overlay
  // or self-contained login block (not containing the editor) is visible.
  const bodyText = document.body?.textContent?.replace(/\s+/g, " ") ?? ""
  if (!matchesLogin(bodyText)) return false
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("div, section, aside, form"))) {
    if (editor && (el === editor || el.contains(editor))) continue
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim()
    if (!text || text.length > 2000 || !matchesLogin(text)) continue
    if (!visibleOverlay(el)) continue
    const style = el.ownerDocument.defaultView?.getComputedStyle(el)
    if (style?.position === "fixed") return true
    if (STRONG_LOGIN_WALL.test(text) && STRONG_LOGIN_METHOD.test(text)) return true
  }
  return false
}

function createDragEvent(type: string, dataTransfer: DataTransfer): Event {
  if (typeof DragEvent !== "undefined") {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })
    if (!event.dataTransfer) {
      Object.defineProperty(event, "dataTransfer", { configurable: true, value: dataTransfer })
    }
    return event
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", { configurable: true, value: dataTransfer })
  return event
}

export function createPostCnAdapter(spec: PostCnSpec): PlatformAdapter & { spec: PostCnSpec; loginRequired(): boolean } {
  const config = PLATFORM_CONFIG[spec.id]
  let disposed = false

  const checkCancelled = () => {
    if (disposed) throw new Error(`${spec.name}发布任务已取消`)
  }

  function loginRequired(): boolean {
    if (loginPageDetected()) return true
    if (spec.loginSelectors?.length && firstVisible(spec.loginSelectors)) return true
    const editor = firstVisible(spec.editor)
    if (hasVisibleLoginModal(spec.loginText, editor)) return true
    if (!spec.loginText) return false
    const body = document.body?.textContent?.replace(/\s+/g, " ") ?? ""
    return spec.loginText.test(body) && !editor
  }

  function findDropTargetByText(pattern: RegExp): HTMLElement | null {
    const candidates = Array.from(document.querySelectorAll<HTMLElement>("div, section, label, button, span, p"))
      .filter(element => {
        if (!visible(element) || isFinalAction(element)) return false
        const text = compact(element.textContent)
        return text.length > 0 && text.length <= 200 && pattern.test(text)
      })
    return candidates.find(element => !candidates.some(other => other !== element && element.contains(other))) ?? null
  }

  function findDropTarget(editor: Element | null): HTMLElement | null {
    if (spec.dropZone?.length) {
      const matched = firstVisible<HTMLElement>(spec.dropZone)
      if (matched) return matched
    }
    if (spec.dropZoneText) {
      const byText = findDropTargetByText(spec.dropZoneText)
      if (byText) return byText
    }
    return spec.dropImages && editor instanceof HTMLElement ? editor : null
  }

  async function waitForDropTarget(editor: Element | null, timeoutMs: number): Promise<HTMLElement | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = findDropTarget(editor)
      if (found || Date.now() >= deadline) return found
      await delay(200)
    }
  }

  function hasVisibleImageUpload(): boolean {
    if ((spec.dropZone?.length || spec.dropZoneText) && findDropTarget(null)) return true
    for (const selector of spec.imageInput ?? IMAGE_INPUTS) {
      for (const input of queryAll<HTMLInputElement>(selector)) {
        if (input.disabled) continue
        if (visible(input) || (input.parentElement && visible(input.parentElement))) return true
      }
    }
    return false
  }

  async function switchMode(): Promise<void> {
    if (!spec.modeLabels?.length) return
    const deadline = Date.now() + 25_000
    for (;;) {
      checkCancelled()
      if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
      if (firstVisible(spec.editor) || (spec.imagesFirst && hasVisibleImageUpload())) return
      const tab = findAction(spec.modeLabels)
      if (tab) {
        if (tab.getAttribute("aria-selected") !== "true" && !tab.closest(".ant-tabs-tab-active")) tab.click()
        await delay(400)
        return
      }
      if (Date.now() >= deadline) throw new PlatformPageChangedError(spec.name, `“${spec.modeLabels[0]}”入口`)
      await delay(200)
    }
  }

  function findBestImageInput(selectors: readonly string[]): HTMLInputElement | null {
    let fallback: HTMLInputElement | null = null
    for (const selector of selectors) {
      const scoped = !IMAGE_INPUTS.includes(selector) && selector.includes(" ")
      let scopedFallback: HTMLInputElement | null = null
      for (const input of queryAll<HTMLInputElement>(selector)) {
        if (input.disabled) continue
        if (input.parentElement && visible(input.parentElement)) {
          noteSelector(selector)
          return input
        }
        if (scoped) {
          const dialog = input.closest("[role='dialog'], dialog")
          if (!dialog || visible(dialog)) scopedFallback ??= input
        }
        if (!fallback) fallback = input
      }
      if (scopedFallback) {
        noteSelector(selector)
        return scopedFallback
      }
    }
    return fallback
  }

  async function waitForImageInput(selectors: readonly string[], timeoutMs: number): Promise<HTMLInputElement | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = findBestImageInput(selectors)
      if (found || Date.now() >= deadline) return found
      await delay(200)
    }
  }

  async function dismissBlockingModals(): Promise<void> {
    if (!spec.dismissSelectors?.length) return
    const button = firstVisible<HTMLElement>(spec.dismissSelectors)
    if (button && !isFinalAction(button)) {
      button.click()
      await delay(250)
    }
  }

  async function waitForEditor(): Promise<TextControl | null> {
    await dismissBlockingModals()
    if (spec.composerTriggers?.length) {
      const trigger = firstVisible<HTMLElement>(spec.composerTriggers)
      if (trigger && !isFinalAction(trigger)) {
        trigger.click()
        await delay(250)
      }
    }
    const hasOpener = Boolean(spec.composerTriggers?.length || spec.composerLabels?.length)
    let editor = await waitForVisible<TextControl>(spec.editor, hasOpener ? 1_500 : (spec.imagesFirst ? 20_000 : 12_000))
    if (editor || !hasOpener) return editor
    await dismissBlockingModals()
    const deadline = Date.now() + 5_000
    let opener: HTMLElement | null = null
    for (;;) {
      const trigger = spec.composerTriggers?.length ? firstVisible<HTMLElement>(spec.composerTriggers) : null
      if (trigger && !isFinalAction(trigger)) {
        opener = trigger
        break
      }
      const action = spec.composerLabels?.length ? findAction(spec.composerLabels) : null
      if (action && !action.closest("[role='dialog'], dialog, form, [aria-modal='true']")) {
        opener = action
        break
      }
      if (Date.now() >= deadline) break
      await delay(200)
    }
    if (opener) opener.click()
    editor = await waitForVisible<TextControl>(spec.editor, 12_000)
    return editor
  }

  async function dropImagesOntoTarget(
    context: PrepareDraftContext,
    targetElement: HTMLElement,
    editor: Element | null,
    images: PublishAssetV1[],
    warnings: string[],
    hasFallbackAfterDrop: boolean
  ): Promise<boolean> {
    if (typeof DataTransfer === "undefined") return false
    const root: ParentNode = editor ? uploadRoot(targetElement, editor) : document
    const baseline = snapshotImages(root)
    const docBaseline = root === document ? baseline : snapshotImages(document)
    const countAdded = () => {
      const inRoot = addedPreviewCount(root, baseline)
      return inRoot > 0 || root === document ? inRoot : addedPreviewCount(document, docBaseline)
    }
    const files = await Promise.all(images.map(asset => postAssetFile(context, asset)))
    const dispatchDrop = (element: HTMLElement, batch: File[]) => {
      const transfer = new DataTransfer()
      for (const file of batch) transfer.items.add(file)
      element.dispatchEvent(createDragEvent("dragenter", transfer))
      element.dispatchEvent(createDragEvent("dragover", transfer))
      element.dispatchEvent(createDragEvent("drop", transfer))
    }

    let reported = 0
    const waitForProgress = async (target: number, timeoutMs: number, firstTimeoutMs?: number, stallMs?: number): Promise<void> => {
      const start = Date.now()
      const deadline = start + timeoutMs
      let lastAdvance = start
      while (reported < target && Date.now() < deadline) {
        checkCancelled()
        const failure = failureText(root)
        if (failure) {
          context.uploadProgress?.fail(images[Math.min(reported, images.length - 1)]!)
          throw new Error(`${spec.name}图片上传失败：${failure}`)
        }
        const completed = Math.min(target, countAdded())
        if (completed > reported) {
          while (reported < completed) context.uploadProgress?.complete(images[reported++]!)
          lastAdvance = Date.now()
        }
        if (reported >= target) break
        if (firstTimeoutMs && reported === 0 && Date.now() - start >= firstTimeoutMs) break
        if (stallMs && reported > 0 && Date.now() - lastAdvance >= stallMs) break
        await delay(200)
      }
    }

    // Try multi-file drop first (works for multi-image dropzones and survives view transitions).
    dispatchDrop(targetElement, files)
    await waitForProgress(
      images.length,
      hasFallbackAfterDrop ? 15_000 : 30_000,
      hasFallbackAfterDrop ? 6_000 : 15_000,
      3_000
    )
    if (reported === 0) return false
    if (reported >= images.length) return true

    // If the dropzone only consumed one file per drop, feed remaining files sequentially.
    while (reported < images.length) {
      checkCancelled()
      const currentTarget = targetElement.isConnected ? targetElement : findDropTarget(editor)
      if (!currentTarget) break
      const prev = reported
      dispatchDrop(currentTarget, [files[reported]!])
      await waitForProgress(reported + 1, 12_000)
      if (reported === prev) break
    }
    if (reported < images.length) {
      images.slice(reported).forEach(item => context.uploadProgress?.skip?.(item))
      warnings.push(`未能确认${spec.name}图片全部上传完成（识别到 ${reported}/${images.length} 张），请在编辑页检查`)
    }
    return true
  }

  async function pasteImagesIntoEditor(
    context: PrepareDraftContext,
    editor: HTMLElement,
    images: PublishAssetV1[],
    warnings: string[]
  ): Promise<boolean> {
    if (typeof ClipboardEvent === "undefined" || typeof DataTransfer === "undefined") return false
    const baseline = snapshotImages(document)
    let reported = 0
    for (const asset of images) {
      checkCancelled()
      const file = await postAssetFile(context, asset)
      editor.focus()
      const transfer = new DataTransfer()
      transfer.items.add(file)
      editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }))
      const target = reported + 1
      const deadline = Date.now() + (reported === 0 ? 6_000 : 12_000)
      while (reported < target && Date.now() < deadline) {
        checkCancelled()
        const failure = failureText(document)
        if (failure) {
          context.uploadProgress?.fail(images[Math.min(reported, images.length - 1)]!)
          throw new Error(`${spec.name}图片上传失败：${failure}`)
        }
        const completed = Math.min(target, addedPreviewCount(document, baseline))
        while (reported < completed) context.uploadProgress?.complete(images[reported++]!)
        if (reported >= target) break
        await delay(200)
      }
      if (reported < target) {
        if (reported === 0) return false
        images.slice(reported).forEach(item => context.uploadProgress?.skip?.(item))
        warnings.push(`未能确认${spec.name}图片全部上传完成（识别到 ${reported}/${images.length} 张），请在编辑页检查`)
        return true
      }
    }
    return reported > 0
  }

  async function uploadThroughFileInput(
    context: PrepareDraftContext,
    input: HTMLInputElement,
    editor: Element | null,
    images: PublishAssetV1[],
    warnings: string[],
    hasFallback: boolean
  ): Promise<boolean> {
    const root: ParentNode = editor ? uploadRoot(input, editor) : document
    const baseline = snapshotImages(root)
    const docBaseline = root === document ? baseline : snapshotImages(document)
    const countAdded = () => {
      const inRoot = addedPreviewCount(root, baseline)
      return inRoot > 0 || root === document ? inRoot : addedPreviewCount(document, docBaseline)
    }
    // A multi-select input takes every image in order; otherwise feed them one by one.
    const batches = input.multiple ? [images] : images.map(asset => [asset])
    let currentInput = input
    let reported = 0
    for (const batch of batches) {
      checkCancelled()
      if (!currentInput.isConnected && spec.imageInput?.length) {
        const refreshed = await waitForImageInput(spec.imageInput, 3_000)
        if (!refreshed) break
        currentInput = refreshed
      }
      const transfer = new DataTransfer()
      for (const asset of batch) transfer.items.add(await postAssetFile(context, asset))
      currentInput.files = transfer.files
      currentInput.dispatchEvent(new Event("change", { bubbles: true }))
      currentInput.dispatchEvent(new Event("input", { bubbles: true }))
      const target = reported + batch.length
      const start = Date.now()
      const deadline = start + 60_000
      while (reported < target) {
        checkCancelled()
        const failure = failureText(root)
        if (failure) {
          context.uploadProgress?.fail(images[reported]!)
          throw new Error(`${spec.name}图片上传失败：${failure}`)
        }
        const completed = Math.min(target, countAdded())
        while (reported < completed) context.uploadProgress?.complete(images[reported++]!)
        if (reported >= target) break
        if (hasFallback && reported === 0 && Date.now() - start >= 6_000) return false
        if (Date.now() >= deadline) {
          images.slice(reported).forEach(asset => context.uploadProgress?.skip?.(asset))
          warnings.push(`未能确认${spec.name}图片全部上传完成（识别到 ${reported}/${images.length} 张），请在编辑页检查`)
          return true
        }
        await delay(250)
      }
    }
    return reported > 0
  }

  async function uploadImages(context: PrepareDraftContext, editor: Element | null, warnings: string[]): Promise<void> {
    const images = imageAssets(context)
    if (!images.length) return
    const hasDropStrategy = Boolean(spec.dropZone?.length || spec.dropZoneText || spec.dropImages)
    const hasPasteStrategy = Boolean(spec.pasteImages && editor instanceof HTMLElement)
    if (!spec.imageInput && !hasDropStrategy && !hasPasteStrategy) {
      images.forEach(asset => context.uploadProgress?.skip?.(asset))
      warnings.push(`${spec.name}暂不支持自动添加图片，请在编辑页手动添加 ${images.length} 张图片`)
      return
    }

    let triedDrop = false
    if (spec.preferDrop && hasDropStrategy) {
      const dropTarget = findDropTarget(editor)
      if (dropTarget) {
        triedDrop = true
        const dropped = await dropImagesOntoTarget(context, dropTarget, editor, images, warnings, Boolean(spec.imageInput?.length || hasPasteStrategy))
        if (dropped) return
      }
    }

    let input: HTMLInputElement | null = null
    if (spec.imageInput?.length) {
      const initialWait = spec.imageTriggers?.length
        ? 800
        : (hasDropStrategy || hasPasteStrategy ? 2_000 : 15_000)
      input = await waitForImageInput(spec.imageInput, initialWait)
      if (!input && spec.imageTriggers?.length) {
        const trigger = firstVisible<HTMLElement>(spec.imageTriggers)
        if (trigger && !isFinalAction(trigger)) {
          trigger.click()
          input = await waitForImageInput(spec.imageInput, 3_000)
        }
      }
    }

    if (input) {
      const hasFallback = Boolean((!triedDrop && hasDropStrategy) || hasPasteStrategy)
      const uploaded = await uploadThroughFileInput(context, input, editor, images, warnings, hasFallback)
      if (uploaded) return
    }

    if (!triedDrop && hasDropStrategy) {
      const dropTarget = await waitForDropTarget(editor, 3_000)
      if (dropTarget) {
        const dropped = await dropImagesOntoTarget(context, dropTarget, editor, images, warnings, hasPasteStrategy)
        if (dropped) return
      }
    }
    if (hasPasteStrategy && editor instanceof HTMLElement) {
      const pasted = await pasteImagesIntoEditor(context, editor, images, warnings)
      if (pasted) return
    }
    if (!spec.requiresImages && (hasDropStrategy || hasPasteStrategy)) {
      images.forEach(asset => context.uploadProgress?.skip?.(asset))
      warnings.push(`${spec.name}未找到图片上传控件，请在编辑页手动添加 ${images.length} 张图片`)
      return
    }
    throw new PlatformPageChangedError(spec.name, "图片上传控件")
  }

  async function fillTitle(title: string, warnings: string[]): Promise<void> {
    if (!title) return
    if (!spec.title) {
      warnings.push(`${spec.name}没有标题栏，标题未同步`)
      return
    }
    const field = await waitForVisible<TextControl>(spec.title, 3_000)
    if (!field) {
      warnings.push(`未找到${spec.name}标题输入框，标题未填写`)
      return
    }
    const limit = spec.titleLimit ?? config.titleLimit
    const chars = Array.from(title)
    if (chars.length > limit) warnings.push(`标题超过${spec.name}上限，已按 ${limit} 个字符填充`)
    await fillControlAsync(field, chars.slice(0, limit).join(""))
  }

  async function prepareDraft(context: PrepareDraftContext): Promise<PrepareDraftResult> {
    disposed = false
    const warnings: string[] = []
    if (postVideoAsset(context.task)) throw new Error(`${spec.name}当前不支持同步视频，请改用图片或取消勾选`)
    if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
    if (spec.requiresImages && !imageAssets(context).length) throw new Error(`${spec.name}至少需要一张图片，请添加图片后重试`)

    await switchMode()
    const uploadBeforeEditor = Boolean(spec.imagesFirst && !firstVisible(spec.editor))
    if (uploadBeforeEditor) await uploadImages(context, null, warnings)

    const editor = await waitForEditor()
    if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
    if (!editor) throw new PlatformPageChangedError(spec.name, "正文编辑器")
    checkCancelled()

    if (spec.authSettleMs) {
      const settleDeadline = Date.now() + spec.authSettleMs
      while (Date.now() < settleDeadline) {
        checkCancelled()
        if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
        await delay(200)
      }
      if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
    }

    const { article } = context.task
    const topics = topicText(article.tags, spec.topics)
    if (spec.topics === "none" && article.tags.some(tag => tag.trim())) {
      warnings.push(`${spec.name}的话题需要在编辑页手动选择，标签未同步`)
    }
    const content = [postBody(article.markdown), topics].filter(Boolean).join("\n\n")
    if (spec.textLimit && Array.from(content).length > spec.textLimit) {
      throw new Error(`${spec.name}正文${topics ? "和话题合计" : ""}超过 ${spec.textLimit} 个字，请精简文案后重试`)
    }

    await fillTitle(meaningfulTitle(article.title), warnings)
    if (content) {
      await fillControlAsync(editor, content)
      const expected = compact(content).slice(0, 16)
      for (let attempt = 0; attempt < 5 && !compact(controlText(editor)).includes(expected); attempt += 1) {
        await delay(200)
      }
      if (!compact(controlText(editor)).includes(expected)) throw new Error(`${spec.name}正文填充失败，请重试`)
    }

    if (!uploadBeforeEditor) await uploadImages(context, editor, warnings)
    checkCancelled()
    if (loginRequired()) throw new Error(`请先登录${spec.site}，登录完成后从发布助手重试`)
    return { draftUrl: location.href, warnings }
  }

  return {
    id: spec.id,
    title: config.label,
    editorUrl: config.editorUrl,
    titleLimit: config.titleLimit,
    spec,
    loginRequired,
    async detectAccount() {
      return loginRequired()
        ? { loggedIn: false, message: `请先登录${spec.site}，登录完成后重试` }
        : { loggedIn: true }
    },
    prepareDraft,
    retry: prepareDraft,
    dispose() {
      disposed = true
    }
  }
}
