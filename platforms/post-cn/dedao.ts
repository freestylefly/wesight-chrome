import { createPostCnAdapter, IMAGE_INPUTS } from "~platforms/post-cn/common"

/** dedao-post. Verified against www.dedao.cn/knowledge/home inline rich-editor composer. */
export const dedaoPostAdapter = createPostCnAdapter({
  id: "dedao-post",
  name: "得到知识城邦",
  site: "得到",
  composerLabels: ["发笔记", "写笔记"],
  editor: [
    "div.editor-content.rich-editor[contenteditable='true']",
    ".rich-editor[contenteditable='true']",
    "textarea[placeholder*='分享']",
    "textarea[placeholder*='想法']",
    "[contenteditable='true'][data-placeholder*='想法']",
    "[role='dialog'] [contenteditable='true']"
  ],
  imageInput: [
    ".pc-multi-file-upload input.pc-multi-file-upload__input[type='file']",
    "input.pc-multi-file-upload__input[type='file']",
    ...IMAGE_INPUTS
  ],
  pasteImages: true,
  topics: "none",
  loginText: /(?:扫码登录|验证码登录|登录得到)/
})
