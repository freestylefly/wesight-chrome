import { createTechArticleAdapter } from "~platforms/article-tech/site"

/** 51CTO 博客: mavon-editor Markdown textarea, CodeMirror, or rich-text editor. */
export const cto51ArticleAdapter = createTechArticleAdapter({
  id: "51cto-article",
  siteName: "51CTO",
  titleSelectors: ["input[placeholder*='标题']", "textarea[placeholder*='标题']", "input#title", "input[name='title']"],
  editors: [
    { selector: "textarea.write-area.auto-textarea-input", mode: "markdown" },
    { selector: ".CodeMirror", mode: "markdown" },
    { selector: ".cm-content", mode: "markdown" },
    { selector: "textarea[placeholder*='Markdown' i], textarea[placeholder*='正文']", mode: "markdown" },
    { selector: "iframe[id^='ueditor_'], .edui-editor iframe, iframe.cke_wysiwyg_frame, iframe[id$='_ifr']", mode: "rich", frame: true },
    { selector: ".ProseMirror[contenteditable='true'], .w-e-text[contenteditable='true'], [contenteditable='true'][role='textbox']", mode: "rich" }
  ],
  // Strictly scoped to mavon-editor's toolbar image dropdown (never .upload-img cover input).
  imageInputs: [
    ".op-image .dropdown-item input[type='file'][accept*='image']",
    ".op-image input[type='file'][accept*='image']"
  ],
  pasteImages: true,
  loginHosts: ["home.51cto.com"],
  settingsHint: "分类、标签与原创声明请在 51CTO 发布设置中确认"
})
