/**
 * Paints design E's marker pin (`MapViewE.dc.html` `.pin`) on a canvas, and
 * keeps one picture of each look (kind × found) at the device pixel ratio,
 * so the map draws a pin with one `drawImage`. The selected pin's look is
 * remade only when it changes (one at a time). Geometry and colours come
 * from `src/data/map-pins.ts`.
 */
import {
  AtlasPacker,
  PIN_BADGE,
  PIN_LIGHT,
  PIN_PIP_EDGE,
  PIN_SHADOW,
  PIN_WHITE,
  UNDERGROUND_BADGE,
  pinExtent,
  pipCentres,
  type AtlasBox,
  type PinGeometry,
} from '@/data/map-pins'
import { TRACK_RING } from '@/data/map-track'

/** What a pin looks like, apart from where it is. */
export interface PinLook {
  fill: string
  tier: number | undefined
  round: boolean
  fit: number
  /** The icon when loaded; null while loading (an empty head) or for none / a failed one (a dot). */
  icon: CanvasImageSource | null
  iconWidth: number
  iconHeight: number
  /** True when there is no icon to wait for (none, or it failed): the plain dot. */
  dot: boolean
  found: boolean
  selected: boolean
  /** Track left's ring 2 (T18): a red ring with a thin white ring outside it, in place of the light ring. */
  tracked?: boolean
}

/**
 * The pin with its tip's end at (0, 0), in the context's current transform,
 * without its shadow (see `PinPicture`): ring, head, icon, badge, dots, tip,
 * in `MapViewE`'s order.
 */
export function paintPin(
  g: CanvasRenderingContext2D,
  geo: PinGeometry,
  look: PinLook,
  accent: string,
): void {
  const { r, headY } = geo
  // Ring: 1.5 px #f8fafc (2 until the user's review of 2026-12-09: "a little bit too thick … 3/4 it");
  // selected: 3 px accent inside 1.5 px white; tracked: 3 px red inside 1.5 px white.
  if (look.selected) {
    disc(g, 0, headY, r + 3 + PIN_RING, PIN_WHITE)
    disc(g, 0, headY, r + 3, accent)
  } else if (look.tracked) {
    const red = TRACK_RING.redWidth
    disc(g, 0, headY, r + 1 + red + TRACK_RING.whiteWidth, TRACK_RING.white)
    disc(g, 0, headY, r + 1 + red, TRACK_RING.red)
    disc(g, 0, headY, r + 1, PIN_LIGHT)
  } else {
    disc(g, 0, headY, r + PIN_RING, PIN_LIGHT)
  }
  disc(g, 0, headY, r, look.fill)

  if (look.icon && look.iconWidth > 0 && look.iconHeight > 0) {
    const w = look.iconWidth
    const h = look.iconHeight
    if (look.round) {
      // A portrait: a circle of head − 4 px, cover, top aligned.
      const side = geo.d - 4
      const s = Math.max(side / w, side / h)
      g.save()
      g.beginPath()
      g.arc(0, headY, side / 2, 0, 2 * Math.PI)
      g.clip()
      g.drawImage(look.icon, -(w * s) / 2, headY - side / 2, w * s, h * s)
      g.restore()
    } else {
      // A box of head × fit, the icon contained in it.
      const box = Math.round(geo.d * look.fit)
      const s = Math.min(box / w, box / h)
      g.drawImage(look.icon, -(w * s) / 2, headY - (h * s) / 2, w * s, h * s)
    }
  } else if (look.dot) {
    disc(g, 0, headY, 3, PIN_LIGHT)
  }

  if (look.found) {
    disc(g, geo.badgeX, geo.badgeY, geo.badgeR, PIN_BADGE)
    // A white check, 10 px bold as the design's glyph.
    const x = geo.badgeX
    const y = geo.badgeY
    g.beginPath()
    g.moveTo(x - 3.2, y + 0.2)
    g.lineTo(x - 1, y + 2.5)
    g.lineTo(x + 3.3, y - 2.4)
    g.lineWidth = 1.8
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.strokeStyle = PIN_WHITE
    g.stroke()
  }

  const pips = pipCentres(look.tier, geo)
  for (let i = 0; i < pips.length; i += 2) {
    disc(g, pips[i]!, pips[i + 1]!, geo.pip / 2 + 1.2, PIN_PIP_EDGE)
    disc(g, pips[i]!, pips[i + 1]!, geo.pip / 2, PIN_WHITE)
  }

  g.beginPath()
  g.moveTo(-geo.tipHalf, -geo.tip)
  g.lineTo(geo.tipHalf, -geo.tip)
  g.lineTo(0, 0)
  g.closePath()
  g.fillStyle = look.selected ? PIN_WHITE : PIN_LIGHT
  g.fill()
}

/** The light ring round a pin's head, CSS px. */
const PIN_RING = 1.5

function disc(g: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
  g.beginPath()
  g.arc(x, y, r, 0, 2 * Math.PI)
  g.fillStyle = fill
  g.fill()
}

/** A pin painted once at a pixel ratio, with its drop shadow; drawn with its anchor on the position. */
export interface PinPicture {
  canvas: HTMLCanvasElement
  /** Its box in `canvas`, device px. */
  sx: number
  sy: number
  w: number
  h: number
  /** The tip's end in the box, device px (whole numbers). */
  ax: number
  ay: number
}

/** One scratch layer for every picture: the pin is painted there, then laid down once with the shadow. */
let layer: HTMLCanvasElement | null = null

/** Paints the pin on the scratch layer at `dpr`; its size and anchor in device px, or null. */
function paintLayer(
  geo: PinGeometry,
  look: PinLook,
  accent: string,
  dpr: number,
  scale = 1,
): { w: number; h: number; ax: number; ay: number } | null {
  const ext = pinExtent(geo)
  // A tracked ring reaches 3 px past the selected one's: room for it.
  const side = ext.side + (look.tracked ? 2 : 0)
  const w = Math.ceil(side * 2 * dpr * scale)
  const h = Math.ceil((ext.up + ext.down) * dpr * scale)
  const ax = Math.round(w / 2)
  const ay = Math.round(ext.up * dpr * scale)
  layer ??= document.createElement('canvas')
  if (layer.width < w || layer.height < h) {
    layer.width = Math.max(layer.width, w)
    layer.height = Math.max(layer.height, h)
  }
  const l = layer.getContext('2d')
  if (!l) return null
  l.setTransform(1, 0, 0, 1, 0, 0)
  l.clearRect(0, 0, w, h)
  l.setTransform(dpr * scale, 0, 0, dpr * scale, ax, ay)
  l.imageSmoothingEnabled = true
  l.imageSmoothingQuality = 'high'
  paintPin(l, geo, look, accent)
  return { w, h, ax, ay }
}

/**
 * Lays the scratch layer's pin at (sx, sy) with one shadow for the whole
 * pin (as CSS `filter: drop-shadow` on `.pin`), so overlapping parts don't
 * darken it.
 */
function stamp(
  g: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  w: number,
  h: number,
  dpr: number,
) {
  g.save()
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(sx, sy, w, h)
  g.beginPath()
  g.rect(sx, sy, w, h)
  g.clip()
  g.shadowColor = PIN_SHADOW.color
  g.shadowOffsetY = PIN_SHADOW.y * dpr
  // CSS blur radius b is a deviation of b / 2; canvas shadowBlur s is one of s / 2.
  g.shadowBlur = PIN_SHADOW.blur * dpr
  g.drawImage(layer!, 0, 0, w, h, sx, sy, w, h)
  g.restore()
}

/**
 * A pin picture on its own canvas (the selected or hovered pin's), reusing
 * `into`'s canvas when given; `scale` paints it that much bigger (sharp, not
 * stretched).
 */
export function pinPicture(
  geo: PinGeometry,
  look: PinLook,
  accent: string,
  dpr: number,
  into?: PinPicture,
  scale = 1,
): PinPicture | null {
  const box = paintLayer(geo, look, accent, dpr, scale)
  if (!box) return null
  const canvas = into?.canvas ?? document.createElement('canvas')
  canvas.width = box.w
  canvas.height = box.h
  const g = canvas.getContext('2d')
  if (!g) return null
  stamp(g, 0, 0, box.w, box.h, dpr)
  const picture = into ?? { canvas, sx: 0, sy: 0, w: 0, h: 0, ax: 0, ay: 0 }
  picture.w = box.w
  picture.h = box.h
  picture.ax = box.ax
  picture.ay = box.ay
  return picture
}

/** An atlas picture with its box (what `PinAtlas.picture` takes back to repaint in place). */
export interface AtlasPicture extends PinPicture {
  box: AtlasBox
}

/**
 * Pin pictures packed in rows on a few large canvases, so a frame's pins
 * mostly come from one source (the browser batches those draws). A look
 * painted again (its icon came) is given its old picture and keeps its box
 * when the size is the same; `clear` drops every page.
 */
export class PinAtlas {
  private pages: { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D }[] = []
  private packer = new AtlasPacker()

  clear(): void {
    for (const page of this.pages) page.canvas.width = page.canvas.height = 0
    this.pages = []
    this.packer.clear()
  }

  picture(
    geo: PinGeometry,
    look: PinLook,
    accent: string,
    dpr: number,
    before?: AtlasPicture | null,
    scale = 1,
  ): AtlasPicture | null {
    const paint = paintLayer(geo, look, accent, dpr, scale)
    if (!paint) return null
    const reuse =
      before && this.pages[before.box.page]?.canvas === before.canvas ? before.box : null
    const box = this.packer.place(paint.w, paint.h, reuse)
    if (!box) return null
    while (this.pages.length < this.packer.pages) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = this.packer.side
      const g = canvas.getContext('2d')
      if (!g) return null
      this.pages.push({ canvas, g })
    }
    const page = this.pages[box.page]!
    if (box === reuse) page.g.clearRect(box.x, box.y, box.w, box.h)
    stamp(page.g, box.x, box.y, box.w, box.h, dpr)
    return { canvas: page.canvas, sx: box.x, sy: box.y, ...paint, box }
  }
}

/**
 * The underground badge (T28) on its own canvas at `dpr`, its disc `r` CSS
 * px in radius (the canvas square, its centre the disc's): a disc of `fill`
 * with a thin dark outline and a white glyph of three stacked layers (the
 * top one filled, two chevrons under it). Painted once per look and size;
 * the map stamps it unscaled.
 */
export function paintUndergroundBadge(
  fill: string,
  dpr: number,
  r: number,
): HTMLCanvasElement | null {
  const line = 1
  const c = r + line
  const size = Math.ceil(c * dpr) * 2
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const g = canvas.getContext('2d')
  if (!g) return null
  g.scale(size / (c * 2), size / (c * 2))
  g.beginPath()
  g.arc(c, c, r, 0, 2 * Math.PI)
  g.fillStyle = fill
  g.fill()
  g.lineWidth = line
  g.strokeStyle = UNDERGROUND_BADGE.outline
  g.stroke()
  // Three layers, 0.27 r apart: rhombi 0.5 r wide and 0.24 r tall each side.
  const a = r * 0.5
  const b = r * 0.24
  const step = r * 0.27
  const top = c - step
  g.fillStyle = UNDERGROUND_BADGE.glyph
  g.strokeStyle = UNDERGROUND_BADGE.glyph
  g.lineWidth = r * 0.12
  g.lineJoin = 'round'
  g.lineCap = 'round'
  g.beginPath()
  g.moveTo(c, top - b)
  g.lineTo(c + a, top)
  g.lineTo(c, top + b)
  g.lineTo(c - a, top)
  g.closePath()
  g.fill()
  for (const y of [top + step, top + 2 * step]) {
    g.beginPath()
    g.moveTo(c - a, y)
    g.lineTo(c, y + b)
    g.lineTo(c + a, y)
    g.stroke()
  }
  return canvas
}
