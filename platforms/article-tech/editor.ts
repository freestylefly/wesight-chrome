import { platformPlainText, sanitizePlatformHtml } from "~lib/content"
import { fillTextControl } from "~platforms/dom"
import { noteSelector } from "~lib/page-trace"

/**
 * Editor helpers shared by the 批 1a tech-community adapters. These sites use a
 * handful of editor families: plain Markdown textareas, CodeMirror 5/6 (often
 * wrapped by bytemd or editor.md), and rich-text contenteditable areas that may
 * sit inside a same-origin iframe (TinyMCE, UEditor, CKEditor 4). Content
 * scripts run in an isolated world, so editors are driven through DOM events
 * (paste / execCommand) rather than their JavaScript instances.
 */

export type EditorMode = "markdown" | "rich"

export interface EditorCandidate {
  selector: string
  mode: EditorMode
  /** The selector names iframes whose same-origin body is the editable area. */
  frame?: boolean
}

export type EditorKind = "textarea" | "codemirror5" | "codemirror6" | "contenteditable"

export interface FoundEditor {
  element: HTMLElement
  /** Element whose text reflects what the editor shows, for verification. */
  display: HTMLElement
  mode: EditorMode
  kind: EditorKind
}

/** Text of the final action buttons the adapters must never click. */
export const FINAL_ACTION_PATTERN = /发布|发表|提交|publish|submit/i

function editableBody(frame: HTMLIFrameElement): HTMLElement | null {
  try {
    const frameDocument = frame.contentDocument ?? frame.contentWindow?.document
    const body = frameDocument?.body
    if (!body) return null
    if (body.getAttribute("contenteditable") === "true" || frameDocument.designMode === "on") return body
    return body.querySelector<HTMLElement>("[contenteditable='true']")
  } catch {
    return null // Cross-origin frames cannot be filled from the content script.
  }
}

function hiddenByAttribute(element: Element): boolean {
  return Boolean(element.closest("[hidden], [aria-hidden='true']"))
}

function classify(element: HTMLElement, mode: EditorMode): FoundEditor | null {
  const cm5Host = element.closest<HTMLElement>(".CodeMirror")
  if (cm5Host) {
    const textarea = element instanceof HTMLTextAreaElement ? element : cm5Host.querySelector<HTMLTextAreaElement>("textarea")
    if (!textarea) return null
    return { element: textarea, display: cm5Host.querySelector<HTMLElement>(".CodeMirror-code, .CodeMirror-lines") ?? cm5Host, mode, kind: "codemirror5" }
  }
  const cm6Host = element.closest<HTMLElement>(".cm-editor")
  if (cm6Host) {
    const content = element.matches(".cm-content") ? element : cm6Host.querySelector<HTMLElement>(".cm-content")
    if (!content) return null
    return { element: content, display: content, mode, kind: "codemirror6" }
  }
  if (element instanceof HTMLTextAreaElement) return { element, display: element, mode, kind: "textarea" }
  if (element.getAttribute("contenteditable") === "true" || element.isContentEditable || element.ownerDocument.designMode === "on") {
    return { element, display: element, mode, kind: "contenteditable" }
  }
  return null
}

export function findEditor(candidates: readonly EditorCandidate[]): FoundEditor | null {
  for (const candidate of candidates) {
    if (candidate.frame) {
      for (const frame of Array.from(document.querySelectorAll<HTMLIFrameElement>(candidate.selector))) {
        const body = editableBody(frame)
        if (body) {
          noteSelector(candidate.selector, "正文编辑器(iframe)")
          return { element: body, display: body, mode: candidate.mode, kind: "contenteditable" }
        }
      }
      continue
    }
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(candidate.selector))) {
      if (hiddenByAttribute(element) && !element.closest(".CodeMirror")) continue
      const found = classify(element, candidate.mode)
      if (found) {
        noteSelector(candidate.selector, `正文编辑器(${found.kind})`)
        return found
      }
    }
  }
  return null
}

export async function waitForEditor(candidates: readonly EditorCandidate[], timeoutMs = 20_000): Promise<FoundEditor | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = findEditor(candidates)
    if (found || Date.now() >= deadline) return found
    await new Promise(resolve => window.setTimeout(resolve, 250))
  }
}

function normalized(text: string): string {
  return text.replace(/\s+/g, "")
}

function shows(display: HTMLElement, expected: string): boolean {
  const full = normalized(expected)
  if (!full) return true
  const current = normalized(display instanceof HTMLTextAreaElement ? display.value : display.textContent ?? "")
  if (!current) return false
  const head = full.slice(0, 16)
  if (current.includes(head)) return true
  // CodeMirror 5/6 virtualizes DOM lines and scrolls to the cursor at the end
  // after pasting long articles, so the head may be scrolled out of the DOM
  // while the tail lines are rendered in the viewport.
  if (full.length > 16) {
    const tail = full.slice(-16)
    if (current.includes(tail)) return true
  }
  return false
}

function execCommand(element: HTMLElement, command: string, value?: string): boolean {
  try {
    const owner = element.ownerDocument
    if (owner.activeElement !== element && !element.contains(owner.activeElement)) return false
    return typeof owner.execCommand === "function" && owner.execCommand(command, false, value)
  } catch {
    return false
  }
}

function selectContents(element: HTMLElement): void {
  const selection = element.ownerDocument.defaultView?.getSelection?.()
  if (!selection) return
  try {
    const range = element.ownerDocument.createRange()
    range.selectNodeContents(element)
    selection.removeAllRanges()
    selection.addRange(range)
  } catch {
    // Best effort; fallback selection events still fire.
  }
}

function editorHasContent(editor: FoundEditor): boolean {
  if (editor.kind === "textarea") return Boolean((editor.element as HTMLTextAreaElement).value.trim())
  return Boolean(editor.display.querySelector("img, figure")) || Boolean((editor.display.textContent ?? "").trim())
}

/**
 * Clears pre-pasted upload artifacts or existing draft text via editor-native
 * commands so neither Markdown (CodeMirror 5/6, textarea) nor rich editors
 * retain duplicate images when the final article body is inserted.
 */
export async function clearEditor(editor: FoundEditor, settleMs = 60): Promise<void> {
  if (editor.kind === "textarea") {
    fillTextControl(editor.element as HTMLTextAreaElement, "")
    return
  }
  if (editor.element.ownerDocument !== document) {
    editor.element.innerHTML = ""
    return
  }
  const view = editor.element.ownerDocument.defaultView as (Window & typeof globalThis) | null
  const KeyboardConstructor = view?.KeyboardEvent ?? globalThis.KeyboardEvent
  const InputConstructor = view?.InputEvent ?? globalThis.InputEvent
  const isMac = /mac|iphone|ipad|ipod/i.test(navigator.platform)
  const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms))

  for (let attempt = 0; attempt < 2 && editorHasContent(editor); attempt++) {
    editor.element.focus()
    if (editor.kind !== "codemirror5") {
      selectContents(editor.element)
      execCommand(editor.element, "selectAll")
    }
    if (typeof KeyboardConstructor !== "undefined") {
      editor.element.dispatchEvent(new KeyboardConstructor("keydown", {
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
    editor.element.ownerDocument.dispatchEvent(new Event("selectionchange"))
    await sleep(settleMs)

    const deleted = editor.kind !== "codemirror5" && execCommand(editor.element, "delete")
    if (!deleted || editorHasContent(editor)) {
      if (typeof KeyboardConstructor !== "undefined") {
        for (const type of ["keydown", "keyup"]) {
          editor.element.dispatchEvent(new KeyboardConstructor(type, {
            key: "Backspace",
            code: "Backspace",
            keyCode: 8,
            which: 8,
            bubbles: true,
            cancelable: true
          } as KeyboardEventInit))
        }
      }
      if (typeof InputConstructor !== "undefined") {
        editor.element.dispatchEvent(new InputConstructor("beforeinput", {
          inputType: "deleteContentBackward",
          bubbles: true,
          cancelable: true
        }))
      }
    }
    await sleep(settleMs)
  }
}

function pastePlainText(element: HTMLElement, text: string): void {
  if (typeof ClipboardEvent === "undefined" || typeof DataTransfer === "undefined") return
  const clipboardData = new DataTransfer()
  clipboardData.setData("text/plain", text)
  element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
}

/** Fills a Markdown source editor. Returns false when the editor did not take the text. */
export function fillMarkdownEditor(editor: FoundEditor, markdown: string): boolean {
  const { element, display, kind } = editor
  if (kind === "textarea") {
    fillTextControl(element as HTMLTextAreaElement, markdown)
    return (element as HTMLTextAreaElement).value === markdown
  }
  element.focus()
  // CodeMirror 6 and contenteditable editors follow the DOM selection, so a
  // retry replaces the previous attempt instead of appending to it.
  if (kind !== "codemirror5") execCommand(element, "selectAll")
  pastePlainText(element, markdown)
  if (shows(display, markdown)) return true
  execCommand(element, "insertText", markdown)
  return shows(display, markdown)
}

/** Fills a rich-text editor with sanitized HTML, waiting briefly for async paste handlers before DOM fallback. */
export async function fillRichEditor(editor: FoundEditor, html: string, text: string, pasteSettleMs = 1_500): Promise<boolean> {
  const { element, display } = editor
  if (editor.kind === "textarea") {
    fillTextControl(element as HTMLTextAreaElement, html)
    return true
  }
  const safeHtml = sanitizePlatformHtml(html)
  const plain = platformPlainText(safeHtml) || text
  const probe = Array.from(normalized(plain)).slice(0, 12).join("")
  const expectedImages = (safeHtml.match(/<img\b/gi) ?? []).length
  const filled = () => probe
    ? normalized(display.textContent ?? "").includes(probe)
    : expectedImages > 0 && display.querySelectorAll("img").length >= expectedImages

  element.focus()
  if (element.ownerDocument === document) {
    execCommand(element, "selectAll")
    const view = element.ownerDocument.defaultView as (Window & typeof globalThis) | null
    const ClipboardConstructor = view?.ClipboardEvent ?? globalThis.ClipboardEvent
    const TransferConstructor = view?.DataTransfer ?? globalThis.DataTransfer
    if (typeof ClipboardConstructor !== "undefined" && typeof TransferConstructor !== "undefined") {
      const clipboardData = new TransferConstructor()
      clipboardData.setData("text/html", safeHtml)
      clipboardData.setData("text/plain", plain)
      const event = new ClipboardConstructor("paste", { bubbles: true, cancelable: true, clipboardData })
      const notPrevented = element.dispatchEvent(event)
      const prevented = !notPrevented || event.defaultPrevented
      const waitMs = prevented ? pasteSettleMs : Math.min(200, Math.round(pasteSettleMs / 8))
      const deadline = Date.now() + waitMs
      while (!filled() && Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 50))
      }
    }
  }
  if (!filled()) element.innerHTML = safeHtml
  const EventConstructor = element.ownerDocument.defaultView?.Event ?? Event
  element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
  element.dispatchEvent(new EventConstructor("change", { bubbles: true }))
  element.dispatchEvent(new EventConstructor("blur", { bubbles: true }))
  return Boolean(normalized(display.textContent ?? ""))
}

/** Title fields are inputs, textareas, or (rarely) a contenteditable heading. */
export function fillTitleControl(element: HTMLElement, title: string): void {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    fillTextControl(element, title)
    return
  }
  element.focus()
  element.textContent = title
  const EventConstructor = element.ownerDocument.defaultView?.Event ?? Event
  element.dispatchEvent(new EventConstructor("input", { bubbles: true }))
  element.dispatchEvent(new EventConstructor("blur", { bubbles: true }))
}

/** Finds a "new draft" button or link by its text, never a final publish action. */
export function findActionByText(texts: readonly string[], extraSelectors: readonly string[] = []): HTMLElement | null {
  const controls = document.querySelectorAll<HTMLElement>(["button", "a", "[role='button']", ...extraSelectors].join(", "))
  for (const control of Array.from(controls)) {
    const label = (control.textContent ?? "").replace(/\s+/g, "")
    if (!label || FINAL_ACTION_PATTERN.test(label) || hiddenByAttribute(control)) continue
    if (texts.some(text => label === text || (label.length <= text.length + 4 && label.includes(text)))) return control
  }
  return null
}
