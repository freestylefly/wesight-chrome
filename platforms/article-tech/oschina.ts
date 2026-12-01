import { createTechArticleAdapter } from "~platforms/article-tech/site"

/** The OSChina blog editor lives under the user's id: /u/<uid>/blog/ai-write. */
export function oschinaEditorRoute(): string | null {
  if (/^\/u\/\d+\/blog\/ai-write(?:\/|$)/.test(location.pathname)) return location.href
  const own = location.pathname.match(/^\/u\/(\d+)(?:\/|$)/)?.[1]
  const linked = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href*='/u/']"))
    .map(link => link.getAttribute("href")?.match(/(?:^|my\.oschina\.net)\/u\/(\d+)(?:\/|$)/)?.[1])
    .find(Boolean)
  const uid = own ?? linked
  return uid ? `https://my.oschina.net/u/${uid}/blog/ai-write` : null
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

/**
 * my.oschina.net / www.oschina.net does not mount /u/<uid> links until the
 * top-right avatar menu (`a.avatar`) is opened. Click it if needed and wait
 * briefly for the write-blog link to appear.
 */
export async function resolveOschinaEditorRoute(timeoutMs = 6_000): Promise<string | null> {
  const immediate = oschinaEditorRoute()
  if (immediate) return immediate

  const deadline = Date.now() + timeoutMs
  let avatarClicked = false
  while (Date.now() < deadline) {
    const found = oschinaEditorRoute()
    if (found) return found
    if (!avatarClicked) {
      // OSChina binds its menu click handler to the inner `a.avatar > div`
      // (containing `.avatar-text`), not `a.avatar` itself; probe selectors in
      // priority order (a single comma-separated querySelector returns the
      // outermost `a.avatar` first in document order!).
      const target = ["a.avatar .avatar-text", "a.avatar > div", ".avatar-text", "a.avatar"]
        .map(selector => document.querySelector<HTMLElement>(selector))
        .find(Boolean)
      if (target) {
        target.click()
        avatarClicked = true
      }
    }
    await sleep(200)
  }
  return oschinaEditorRoute()
}

/** OSChina 博客: AiEditor (Tiptap/ProseMirror), Markdown or rich-text editor, reached through the user's space. */
export const oschinaArticleAdapter = createTechArticleAdapter({
  id: "oschina-article",
  siteName: "OSChina",
  titleSelectors: ["input.title-input", "input[placeholder*='标题']", "textarea[placeholder*='标题']", "input[name='title']"],
  editors: [
    { selector: "div.tiptap.ProseMirror.aie-content[contenteditable='true']", mode: "rich" },
    { selector: ".CodeMirror", mode: "markdown" },
    { selector: ".cm-content", mode: "markdown" },
    { selector: "textarea[placeholder*='Markdown' i], textarea[placeholder*='正文'], textarea[placeholder*='内容']", mode: "markdown" },
    { selector: "iframe.cke_wysiwyg_frame, iframe[id$='_ifr']", mode: "rich", frame: true },
    { selector: ".ProseMirror[contenteditable='true'], .ck-editor__editable[contenteditable='true'], [contenteditable='true'][role='textbox']", mode: "rich" }
  ],
  imageInputs: [
    "aie-image input[type='file'][accept*='image']",
    "aie-image input[type='file']",
    ".aie-header input[type='file'][accept*='image']"
  ],
  pasteImages: true,
  loginUrlPattern: /\/home\/login(?:[/?#]|$)/,
  editorRoute: () => resolveOschinaEditorRoute(),
  settingsHint: "分类、标签与原创声明请在 OSChina 发布设置中确认"
})
