import { createPostCnAdapter, IMAGE_INPUTS } from "~platforms/post-cn/common"

/** kuaishou-post. Verified against cp.kuaishou.com/article/publish/video?tabType=2. */
export const kuaishouPostAdapter = createPostCnAdapter({
  id: "kuaishou-post",
  name: "快手图文",
  site: "快手创作者服务平台",
  modeLabels: ["上传图文", "发布图文"],
  imagesFirst: true,
  requiresImages: true,
  imageInput: [
    "input[type='file'][accept*='image']",
    ...IMAGE_INPUTS
  ],
  dropZone: ["[class*='dragger-container']"],
  dropZoneText: /拖拽图片到此/,
  dropImages: true,
  preferDrop: true,
  editor: [
    "#work-description-edit",
    "[contenteditable='true'][placeholder*='描述']",
    "[contenteditable='true'][data-placeholder*='描述']",
    "[contenteditable='true'][placeholder*='作品']",
    "[contenteditable='true'][data-placeholder*='作品']",
    "[contenteditable='true'][role='textbox']",
    "textarea[placeholder*='描述']"
  ],
  topics: "hash",
  loginText: /(?:扫码登录|验证码登录|密码登录)/,
  textLimit: 500
})
