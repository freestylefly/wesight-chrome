import { createPostCnAdapter, IMAGE_INPUTS } from "~platforms/post-cn/common"

/** maimai-post. Verified against maimai.cn/community/home/following inline composer. */
export const maimaiPostAdapter = createPostCnAdapter({
  id: "maimai-post",
  name: "脉脉动态",
  site: "脉脉",
  composerLabels: ["发动态"],
  editor: [
    "div.peer[contenteditable='true']",
    "textarea[placeholder*='分享']",
    "textarea[placeholder*='说点什么']",
    "[contenteditable='true'][data-placeholder*='分享']",
    "[role='dialog'] [contenteditable='true']",
    "[contenteditable='true']"
  ],
  imageInput: [
    "input[type='file'][accept='image/*']",
    ...IMAGE_INPUTS
  ],
  pasteImages: true,
  topics: "none",
  loginText: /(?:登录脉脉|扫码登录|验证码登录)/
})
