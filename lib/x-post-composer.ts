/**
 * Finds the parts of X's Post window. X currently serves two web clients: the
 * older one marks its controls with data-testid, the newer one ("x-web") has
 * no such markers and uses a plain textarea plus a hidden multi-file input.
 */
const LEGACY_EDITOR = '[data-testid="tweetTextarea_0"]'

export function xComposerEditor(dialog: ParentNode): HTMLElement | null {
  const legacy = dialog.querySelector<HTMLElement>(LEGACY_EDITOR)
  if (legacy) return legacy.matches('[contenteditable="true"]') ? legacy : legacy.querySelector<HTMLElement>('[contenteditable="true"], textarea') ?? legacy
  return dialog.querySelector('input[type="file"][multiple]')
    ? dialog.querySelector<HTMLElement>('textarea[aria-multiline="true"]') : null
}

export function xComposerDialog(): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => xComposerEditor(dialog)) ?? null
}

export function xComposerText(dialog: ParentNode): string {
  const editor = xComposerEditor(dialog)
  return editor instanceof HTMLTextAreaElement ? editor.value : editor?.innerText ?? editor?.textContent ?? ""
}

export function xComposerFileInput(dialog: ParentNode): HTMLInputElement | null {
  return dialog.querySelector<HTMLInputElement>('input[data-testid="fileInput"]')
    ?? dialog.querySelector<HTMLInputElement>('input[type="file"][multiple]')
    ?? dialog.querySelector<HTMLInputElement>('input[type="file"]')
}

export function xComposerAttachedCount(dialog: ParentNode): number {
  const attachments = dialog.querySelector('[data-testid="attachments"]')
  if (attachments) {
    const previews = attachments.querySelectorAll('[data-testid="tweetPhoto"], [data-testid="mediaPreview"]')
    return previews.length || attachments.querySelectorAll("img").length
  }
  // The new client previews picked files from blob URLs and restored media from X's media host.
  return Array.from(dialog.querySelectorAll("img, video"))
    .filter(node => /^blob:|^https:\/\/(?:pbs|video)\.twimg\.com\/(?:media|ext_tw_video|tweet_video|amplify_video)/.test(node.getAttribute("src") ?? "")).length
}

/** Read only: tells whether X still blocks Post, for example while uploading. Never clicks it. */
export function xComposerPostDisabled(dialog: ParentNode): boolean {
  const button = dialog.querySelector('[data-testid="tweetButton"]')
    // In the new client Post is the last button of the window.
    ?? (dialog.querySelector(LEGACY_EDITOR) ? null : Array.from(dialog.querySelectorAll("button")).at(-1))
  return button?.getAttribute("aria-disabled") === "true" || (button instanceof HTMLButtonElement && button.disabled)
}
