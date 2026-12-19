/**
 * Copies text. Falls back to selecting `element` and the legacy copy command
 * where the Clipboard API is missing (plain-http origins); false if both fail,
 * with the text left selected for a manual copy.
 */
export async function copyText(text: string, element?: HTMLElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Permission denied or not focused: fall through to the selection route.
  }
  if (!element) return false
  const selection = window.getSelection()
  selection?.selectAllChildren(element)
  try {
    return document.execCommand('copy')
  } catch {
    return false
  }
}
