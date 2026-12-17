import { CONCEPT_SPRITE_HEIGHT, CONCEPT_SPRITE_WIDTH, MAX_CONCEPT_CHARACTERS } from "@agent-office/shared";
import type { ConceptSprite } from "../../../../electron/characterConcepts";
import { distance, toLab, type Lab, type PhotoPixels, type Rect } from "./photoLook";

/**
 * Makes office characters from a picture: removes the background, finds the separate figures and
 * redraws each as a small sprite with few colors. It only handles numbers, so it runs without a
 * DOM; decoding the picture is the caller's job. Nothing recognizes who or what is in the picture.
 */

export type CastMember = { sprite: ConceptSprite; box: Rect };
type Mask = Uint8Array;

/** How far a color may be from the background and still count as background (CIELAB, see `distance`). */
export const BACKGROUND_STRENGTH = { min: 3, max: 30, initial: 9 };

const W = CONCEPT_SPRITE_WIDTH;
const H = CONCEPT_SPRITE_HEIGHT;
/** Empty rows kept under the feet, where the shadow shows. */
const GROUND = 2;
const MAX_COLORS = 16;
const MAX_BACKGROUND_COLORS = 6;
/** A figure covers at least this share of the picture, and of the largest figure in it. */
const MIN_AREA = 0.004;
const MIN_RELATIVE_AREA = 0.12;
/** Samples taken per side of one sprite pixel. */
const GRID = 5;
/** Outlines and eyes are thin; without this they would be outvoted by the surface around them. */
const DARK_VOTES = 1.8;
const DARK = 38;

const labAt = ({ data }: PhotoPixels, pixel: number): Lab =>
  toLab(data[pixel * 4] ?? 0, data[pixel * 4 + 1] ?? 0, data[pixel * 4 + 2] ?? 0);
const opaque = ({ data }: PhotoPixels, pixel: number) => (data[pixel * 4 + 3] ?? 255) >= 128;

/** Pixels that belong to a figure (1) rather than to the background (0). */
function figureMask(image: PhotoPixels, strength: number): Mask {
  const { width, height } = image;
  const mask = new Uint8Array(width * height).fill(1);
  const border: number[] = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);

  // A cut-out picture already says what is background.
  if (border.filter((pixel) => !opaque(image, pixel)).length > border.length * 0.2) {
    for (let pixel = 0; pixel < mask.length; pixel++) if (!opaque(image, pixel)) mask[pixel] = 0;
    return mask;
  }

  // The main colors along the edge of the picture, then everything of those colors that is connected to the
  // edge. A white character on a white page survives, because its outline stands in between.
  const colors: Array<{ lab: Lab; count: number }> = [];
  for (const pixel of border) {
    const lab = labAt(image, pixel);
    const known = colors.find((color) => distance(color.lab, lab) < 7);
    if (known) known.count++;
    else colors.push({ lab, count: 1 });
  }
  const background = colors.sort((a, b) => b.count - a.count).slice(0, MAX_BACKGROUND_COLORS)
    .filter(({ count }) => count >= border.length * 0.04).map(({ lab }) => lab);
  const isBackground = (pixel: number) => {
    const lab = labAt(image, pixel);
    return background.some((color) => distance(color, lab) <= strength);
  };
  const queue: number[] = [];
  const visit = (pixel: number) => {
    if (mask[pixel] === 0 || !isBackground(pixel)) return;
    mask[pixel] = 0;
    queue.push(pixel);
  };
  border.forEach(visit);
  while (queue.length > 0) {
    const pixel = queue.pop()!;
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < width * (height - 1)) visit(pixel + width);
  }
  return mask;
}

type Figure = { pixels: number[]; left: number; top: number; right: number; bottom: number };

/** Connected groups of figure pixels, largest first. */
function figures(mask: Mask, width: number): Figure[] {
  const seen = new Uint8Array(mask.length);
  const found: Figure[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const figure: Figure = { pixels: [start], left: width, top: mask.length, right: 0, bottom: 0 };
    seen[start] = 1;
    // `pixels` doubles as the queue.
    for (let at = 0; at < figure.pixels.length; at++) {
      const pixel = figure.pixels[at]!;
      const x = pixel % width;
      const y = (pixel - x) / width;
      figure.left = Math.min(figure.left, x);
      figure.right = Math.max(figure.right, x);
      figure.top = Math.min(figure.top, y);
      figure.bottom = Math.max(figure.bottom, y);
      const join = (next: number) => {
        if (!mask[next] || seen[next]) return;
        seen[next] = 1;
        figure.pixels.push(next);
      };
      if (x > 0) join(pixel - 1);
      if (x < width - 1) join(pixel + 1);
      if (y > 0) join(pixel - width);
      if (pixel + width < mask.length) join(pixel + width);
    }
    found.push(figure);
  }
  return found.sort((a, b) => b.pixels.length - a.pixels.length);
}

const boxOf = ({ left, top, right, bottom }: Figure): Rect => ({ x: left, y: top, width: right - left + 1, height: bottom - top + 1 });

/** The figure's main colors, most common first. Colors that are close together count as one. */
function paletteOf(image: PhotoPixels, pixels: readonly number[]): Array<{ lab: Lab; hex: string }> {
  const bins = new Map<number, { r: number; g: number; b: number; count: number }>();
  for (const pixel of pixels) {
    const [r, g, b] = [0, 1, 2].map((channel) => image.data[pixel * 4 + channel] ?? 0) as [number, number, number];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, count: 0 };
    bin.r += r; bin.g += g; bin.b += b; bin.count++;
    bins.set(key, bin);
  }
  const chosen: Array<{ lab: Lab; hex: string }> = [];
  for (const { r, g, b, count } of [...bins.values()].sort((a, b) => b.count - a.count)) {
    if (chosen.length === MAX_COLORS) break;
    const color = [r, g, b].map((sum) => Math.round(sum / count)) as [number, number, number];
    const lab = toLab(...color);
    if (chosen.some((other) => distance(other.lab, lab) < 9)) continue;
    chosen.push({ lab, hex: `#${color.map((channel) => channel.toString(16).padStart(2, "0")).join("")}` });
  }
  return chosen;
}

/** Redraws the pixels of `box` for which `belongs` holds as a sprite standing on the bottom edge. */
function redraw(image: PhotoPixels, box: Rect, pixels: readonly number[]): ConceptSprite | null {
  const belongs = new Set(pixels);
  const palette = paletteOf(image, pixels);
  if (palette.length === 0) return null;
  const nearest = new Map<number, number>();
  const colorOf = (pixel: number) => {
    const known = nearest.get(pixel);
    if (known !== undefined) return known;
    const lab = labAt(image, pixel);
    let best = 0;
    for (let index = 1; index < palette.length; index++) {
      if (distance(palette[index]!.lab, lab) < distance(palette[best]!.lab, lab)) best = index;
    }
    nearest.set(pixel, best);
    return best;
  };

  const scale = Math.min(W / box.width, (H - GROUND) / box.height);
  const width = Math.max(1, Math.round(box.width * scale));
  const height = Math.max(1, Math.round(box.height * scale));
  const left = Math.floor((W - width) / 2);
  const top = H - GROUND - height;
  const signs = Array<string>(W * H).fill(".");
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const votes = new Map<number, number>();
      let covered = 0;
      for (let step = 0; step < GRID * GRID; step++) {
        const column = box.x + Math.min(box.width - 1, Math.floor(((x + ((step % GRID) + 0.5) / GRID) / width) * box.width));
        const row = box.y + Math.min(box.height - 1, Math.floor(((y + (Math.floor(step / GRID) + 0.5) / GRID) / height) * box.height));
        const pixel = row * image.width + column;
        if (!belongs.has(pixel)) continue;
        covered++;
        const color = colorOf(pixel);
        votes.set(color, (votes.get(color) ?? 0) + (palette[color]!.lab[0] < DARK ? DARK_VOTES : 1));
      }
      if (covered * 2 < GRID * GRID) continue;
      const winner = [...votes].sort((a, b) => b[1] - a[1])[0]![0];
      signs[(top + y) * W + left + x] = winner.toString(36);
    }
  }
  if (!signs.some((sign) => sign !== ".")) return null;
  return { palette: palette.map(({ hex }) => hex), pixels: signs.join("") };
}

/** Joins loose parts, such as a floating ear or a held object, to the large figure whose box they lie in. */
function withLooseParts(figure: Figure, small: readonly Figure[]): Figure {
  const margin = Math.max(2, 0.04 * Math.max(figure.right - figure.left, figure.bottom - figure.top));
  const parts = small.filter((part) => part.pixels.length >= 12 &&
    part.left >= figure.left - margin && part.right <= figure.right + margin &&
    part.top >= figure.top - margin && part.bottom <= figure.bottom + margin);
  return parts.reduce<Figure>((all, part) => ({
    pixels: all.pixels.concat(part.pixels),
    left: Math.min(all.left, part.left), right: Math.max(all.right, part.right),
    top: Math.min(all.top, part.top), bottom: Math.max(all.bottom, part.bottom),
  }), figure);
}

/**
 * Finds the separate characters in a picture, in reading order. The result is empty when the
 * background cannot be told apart; the user then marks the characters with `castFromBox`.
 */
export function castFromPicture(image: PhotoPixels, strength: number = BACKGROUND_STRENGTH.initial): CastMember[] {
  const area = image.width * image.height;
  const mask = figureMask(image, strength);
  if (mask.reduce((sum, value) => sum + value, 0) > area * 0.92) return [];
  const all = figures(mask, image.width);
  const least = Math.max(64, area * MIN_AREA, (all[0]?.pixels.length ?? 0) * MIN_RELATIVE_AREA);
  const large = all.filter((figure) => figure.pixels.length >= least).slice(0, MAX_CONCEPT_CHARACTERS);
  const small = all.filter((figure) => figure.pixels.length < least);
  const cast = large.map((figure) => {
    const whole = withLooseParts(figure, small);
    const box = boxOf(whole);
    return { box, sprite: redraw(image, box, whole.pixels) };
  }).filter((member): member is CastMember => member.sprite !== null);

  // Reading order: characters whose heights overlap by half stand in the same row.
  const rows: CastMember[][] = [];
  for (const member of [...cast].sort((a, b) => a.box.y + a.box.height / 2 - b.box.y - b.box.height / 2)) {
    const middle = member.box.y + member.box.height / 2;
    const row = rows.find(([first]) => middle > first!.box.y && middle < first!.box.y + first!.box.height);
    if (row) row.push(member);
    else rows.push([member]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box.x - b.box.x));
}

/**
 * Makes the character inside a box the user drew. The background is judged by the edge of the box;
 * if that does not leave a plausible figure, the box itself is used with its corners rounded off.
 */
export function castFromBox(image: PhotoPixels, wanted: Rect, strength: number = BACKGROUND_STRENGTH.initial): CastMember | null {
  const x = Math.max(0, Math.round(wanted.x));
  const y = Math.max(0, Math.round(wanted.y));
  const width = Math.min(image.width, Math.round(wanted.x + wanted.width)) - x;
  const height = Math.min(image.height, Math.round(wanted.y + wanted.height)) - y;
  if (width < 8 || height < 8) return null;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    for (let at = 0; at < width * 4; at++) data[row * width * 4 + at] = image.data[((y + row) * image.width + x) * 4 + at] ?? 0;
  }
  const crop: PhotoPixels = { data, width, height };

  const [largest, ...rest] = figures(figureMask(crop, strength), width);
  let pixels: number[];
  let box: Rect;
  if (largest && largest.pixels.length >= width * height * 0.08 && largest.pixels.length <= width * height * 0.92) {
    const whole = withLooseParts(largest, rest);
    pixels = whole.pixels;
    box = boxOf(whole);
  } else {
    box = { x: 0, y: 0, width, height };
    pixels = Array.from({ length: width * height }, (_, pixel) => pixel).filter((pixel) => {
      const across = Math.abs(((pixel % width) + 0.5) / width * 2 - 1);
      const down = Math.abs((Math.floor(pixel / width) + 0.5) / height * 2 - 1);
      return opaque(crop, pixel) && across ** 4 + down ** 4 <= 1;
    });
  }
  const sprite = redraw(crop, box, pixels);
  return sprite && { sprite, box: { ...box, x: box.x + x, y: box.y + y } };
}
