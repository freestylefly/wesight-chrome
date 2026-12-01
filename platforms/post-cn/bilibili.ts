import { createPostCnAdapter, IMAGE_INPUTS } from "~platforms/post-cn/common"

/** bilibili-post. Verified against t.bilibili.com dynamic composer. */
export const bilibiliPostAdapter = createPostCnAdapter({
  id: "bilibili-post",
  name: "B站动态",
  site: "哔哩哔哩",
  editor: [
    ".bili-rich-textarea__inner[contenteditable='true']",
    "[contenteditable='true'][placeholder*='分享']",
    "[contenteditable='true'][data-placeholder*='分享']",
    "textarea[placeholder*='分享']",
    "[contenteditable='true'][role='textbox']"
  ],
  title: ["input[placeholder*='标题']"],
  titleLimit: 20,
  imageInput: IMAGE_INPUTS,
  dropZone: [
    ".bili-rich-textarea__inner[contenteditable='true']",
    ".bili-pics-uploader",
    ".bili-dyn-publishing"
  ],
  dropImages: true,
  pasteImages: true,
  topics: "hash-pair",
  loginText: /(?:扫描二维码登录|密码登录|短信登录|登录后你可以)/,
  textLimit: 1000
})
