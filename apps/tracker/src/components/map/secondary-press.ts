/**
 * The map's "right-click" (design R1): a mouse right-click, a long press on
 * touch, or the ContextMenu key / Shift+F10 on a focused card. Browsers send
 * a `contextmenu` event for several of these too (Android after a long
 * press, Windows for the key), so this decides when the action happens:
 * exactly once per gesture, and a long press swallows the click that follows
 * it. Pure (time comes from `now`); the region cards and the canvas drive it.
 */

/** A press held this long without moving is a long press. */
export const LONG_PRESS_MS = 500
/** Moving more than this (CSS px) cancels it. */
export const LONG_PRESS_SLOP = 10
/** A `contextmenu` this soon after a long press or the key is that gesture's own (ignored). */
export const MENU_ECHO_MS = 800

/** The ContextMenu key, or Shift+F10 (no other modifier). */
export function isContextMenuKey(e: {
  key: string
  shiftKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}): boolean {
  if (e.key === 'ContextMenu') return true
  return e.key === 'F10' && !!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
}

export class SecondaryPress {
  private pressing = false
  private x = 0
  private y = 0
  private pressFired = false
  private firedAt = Number.NEGATIVE_INFINITY
  private swallow = false

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A pointer went down. True: a touch or pen press, start the long-press timer. */
  down(x: number, y: number, pointerType: string): boolean {
    this.pressFired = false
    this.swallow = false
    if (pointerType === 'mouse') {
      this.pressing = false
      return false
    }
    this.pressing = true
    this.x = x
    this.y = y
    return true
  }

  /** The pointer moved. True: it moved too far, cancel the timer. */
  move(x: number, y: number): boolean {
    if (!this.pressing) return false
    if (Math.hypot(x - this.x, y - this.y) <= LONG_PRESS_SLOP) return false
    this.pressing = false
    return true
  }

  /** The pointer is up or cancelled. */
  up(): void {
    this.pressing = false
  }

  /** The long-press timer ran out. True: do the action. */
  timeout(): boolean {
    if (!this.pressing || this.pressFired) return false
    this.pressFired = true
    this.swallow = true
    this.firedAt = this.now()
    return true
  }

  /** A key went down. True: it is the context-menu key, do the action (and prevent its default). */
  key(e: Parameters<typeof isContextMenuKey>[0]): boolean {
    // A key's own click (Enter, Space) is never a long press's.
    this.swallow = false
    if (!isContextMenuKey(e)) return false
    this.firedAt = this.now()
    return true
  }

  /**
   * A `contextmenu` event (always prevent its default on these targets).
   * True: do the action; false: the long press or key already did.
   */
  menu(): boolean {
    if (this.now() - this.firedAt < MENU_ECHO_MS) return false
    if (this.pressing) {
      // The browser's long press came before the timer: it is this press's action.
      this.pressFired = true
      this.swallow = true
      this.pressing = false
      this.firedAt = this.now()
    }
    return true
  }

  /** A click. False: it ends a long press, swallow it. */
  click(): boolean {
    if (!this.swallow) return true
    this.swallow = false
    return false
  }
}
