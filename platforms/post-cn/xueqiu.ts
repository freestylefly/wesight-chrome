import { createPostCnAdapter, IMAGE_INPUTS } from "~platforms/post-cn/common"

/** xueqiu-post. Verified against https://www.xueqiu.com/ inline lite-editor composer. */
export const xueqiuPostAdapter = createPostCnAdapter({
  id: "xueqiu-post",
  name: "雪球",
  site: "雪球",
  dismissSelectors: [".modal.modal__beginner__guide .close_wrap"],
  composerTriggers: [
    ".lite-editor .fake-placeholder",
    ".lite-editor__textarea.post_status"
  ],
  composerLabels: ["发表你的观点...", "发帖", "发讨论"],
  editor: [
    ".lite-editor .medium-editor-element[contenteditable='true']",
    "[role='dialog'] [contenteditable='true']",
    "textarea[placeholder*='分享']",
    "[contenteditable='true'][data-placeholder*='分享']",
    "[contenteditable='true'][placeholder*='分享']"
  ],
  imageInput: [
    ".lite-editor .js-hidden input[type='file']",
    ".lite-editor input[type='file']",
    ...IMAGE_INPUTS
  ],
  pasteImages: true,
  topics: "hash-pair",
  loginText: /(?:手机号登录|验证码登录|密码登录|扫码登录)/
})
