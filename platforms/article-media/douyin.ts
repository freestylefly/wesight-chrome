/**
 * 抖音文章 (creator.douyin.com) runs a Tiptap editor whose toolbar icons carry
 * hashed class names and no labels. Its image tool opens a Semi modal
 * (“上传图片”) with its own file input, then a crop step (“图片编辑”) that
 * only inserts the image once “确定” is clicked. Checked against the live
 * editor on 2026-11-23.
 */
import {
  BODY_FALLBACKS,
  COVER_FALLBACKS,
  DIGEST_FALLBACKS,
  TAG_FALLBACKS,
  TITLE_FALLBACKS
} from "~platforms/article-media/common"
import { createArticleAdapter, safeClick, waitFor } from "~platforms/article-media/kit"

const MODAL = ".semi-modal"
const CONFIRM_TEXT = "确定"
const MODAL_INPUT_TIMEOUT_MS = 3_000
const CROP_STEP_TIMEOUT_MS = 10_000

function modalImageInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(`${MODAL} input[type='file'][accept*='image']`)
}

/**
 * The image icon has no label; it is the toolbar icon right after the quote
 * icon, the only one whose SVG carries a stable id.
 */
export function douyinImageButton(): HTMLElement | null {
  const quote = document.querySelector("#article_quote_svg__a")?.closest("svg")?.parentElement
  const next = quote?.nextElementSibling
  if (!(next instanceof HTMLElement) || next.getAttribute("aria-disabled") === "true") return null
  return next.querySelector("svg") ? next : null
}

function confirmButton(): HTMLButtonElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(`${MODAL} button`))
  return buttons.find(button => !button.disabled && button.textContent?.trim() === CONFIRM_TEXT) ?? null
}

function closeModal(): void {
  safeClick(document.querySelector<HTMLElement>(`${MODAL} .semi-modal-close`))
}

export async function uploadDouyinImage(file: File): Promise<boolean> {
  let input = modalImageInput()
  if (!input) {
    if (!safeClick(douyinImageButton())) return false
    input = await waitFor(modalImageInput, MODAL_INPUT_TIMEOUT_MS, 100)
  }
  if (!input) return false
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event("change", { bubbles: true }))
  const confirm = await waitFor(confirmButton, CROP_STEP_TIMEOUT_MS, 150)
  if (!confirm || !safeClick(confirm)) {
    closeModal()
    return false
  }
  return true
}

/**
 * Images are block nodes in the 抖音 editor: pasting `<p><img></p>` splits the
 * paragraph and leaves an empty line above every image, while a bare `<img>`
 * does not. Unwrap paragraphs that hold nothing but images.
 */
export function unwrapImageParagraphs(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html")
  for (const paragraph of Array.from(parsed.body.querySelectorAll("p"))) {
    const images = Array.from(paragraph.querySelectorAll("img"))
    if (!images.length) continue
    const onlyImages = Array.from(paragraph.childNodes).every(node =>
      node.nodeName === "IMG"
      || node.nodeName === "BR"
      || (node.nodeType === Node.TEXT_NODE && !(node.textContent ?? "").trim()))
    if (onlyImages) paragraph.replaceWith(...images)
  }
  return parsed.body.innerHTML
}

export const douyinArticleAdapter = createArticleAdapter({
  id: "douyin-article",
  loginMessage: "请先登录抖音创作者中心",
  loginTexts: ["扫码登录", "验证码登录", "密码登录"],
  title: ["input[placeholder*='请输入文章标题']", "textarea[placeholder*='请输入文章标题']", ...TITLE_FALLBACKS],
  body: [".tiptap.ProseMirror[contenteditable='true']", ...BODY_FALLBACKS],
  digest: ["input[placeholder*='添加内容摘要']", ...DIGEST_FALLBACKS],
  tags: TAG_FALLBACKS,
  uploadImage: uploadDouyinImage,
  prepareHtml: unwrapImageParagraphs,
  coverInputs: COVER_FALLBACKS,
  notes: ["封面、话题和可见范围请在抖音文章编辑页确认"]
})
