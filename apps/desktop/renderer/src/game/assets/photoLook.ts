import type { CustomLook, HairStyle } from "@agent-office/shared";

/**
 * Reads a character look from a photo of a person. Nothing here detects a face: the user places a
 * square over it, and colors are measured in fixed places around that square. This module only
 * handles numbers, so it runs without a DOM; decoding the photo is the caller's job.
 */

/** RGBA pixels row by row, as `ImageData` holds them. */
export type PhotoPixels = { readonly data: ArrayLike<number>; readonly width: number; readonly height: number };
/** The square the user placed over the face (hairline to chin), in photo pixels. */
export type FaceFrame = { x: number; y: number; size: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type PhotoPart = "skin" | "hair" | "hairStyle" | "shirt";

export type PhotoReading = {
  skin: string | null;
  hair: string | null;
  hairStyle: HairStyle | null;
  shirt: string | null;
  /** Why a part is null. A part that could not be read is never guessed. */
  problems: Partial<Record<PhotoPart, string>>;
};

export type Lab = readonly [number, number, number];
type Sample = { r: number; g: number; b: number; lab: Lab };
type Color = Sample;

const MAX_SAMPLES = 2500;
/** Fewer usable pixels than this say nothing reliable about a region. */
const MIN_SAMPLES = 24;
/** Color distances, in CIELAB units with lightness counted for less (see `distance`). */
const CLUSTER_RADIUS = 14;
const BACKGROUND_RADIUS = 9;
const SKIN_RADIUS = 13;
const HAIR_RADIUS = 16;
/** Hair and clothing closer in color than this cannot be told apart. */
const MERGE_RADIUS = 8;
/** Heights below the top of the face frame, in frame heights (0.5 is about ear level, 1 the chin). */
const SIDE_HEIGHT = 1.7;
/** Hair that lies flat on the head only spreads out beside the face from about here. */
const HAIR_START = 0.6;
const SHOULDERS = 1.2;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Where each part is read, relative to the face frame. The studio draws the same rectangles as guides. */
export function photoRegions({ x, y, size }: FaceFrame): { skin: Rect; hair: Rect; sides: [Rect, Rect]; shirt: Rect } {
  return {
    // Cheeks and nose: below a fringe, above a beard.
    skin: { x: x + 0.2 * size, y: y + 0.35 * size, width: 0.6 * size, height: 0.45 * size },
    // Narrow and close to the hairline, where little but hair is found.
    hair: { x: x + 0.2 * size, y: y - 0.2 * size, width: 0.6 * size, height: 0.25 * size },
    // Hair that hangs down passes through these on its way to the shoulders.
    sides: [
      { x: x - 0.18 * size, y, width: 0.26 * size, height: SIDE_HEIGHT * size },
      { x: x + 0.92 * size, y, width: 0.26 * size, height: SIDE_HEIGHT * size },
    ],
    // Starts below the neck.
    shirt: { x: x - 0.2 * size, y: y + 1.4 * size, width: 1.4 * size, height: 0.7 * size },
  };
}

/** Smallest side the face frame may have in a photo of this size. */
export function minFrameSize(width: number, height: number): number {
  const shorter = Math.min(width, height);
  return Math.min(shorter, Math.max(8, Math.round(shorter * 0.1)));
}

/** The nearest frame that is square, not too small and entirely inside the photo. */
export function clampFrame(frame: FaceFrame, width: number, height: number): FaceFrame {
  const finite = (value: number) => (Number.isFinite(value) ? value : 0);
  const size = Math.round(clamp(finite(frame.size), minFrameSize(width, height), Math.min(width, height)));
  return {
    x: Math.round(clamp(finite(frame.x), 0, width - size)),
    y: Math.round(clamp(finite(frame.y), 0, height - size)),
    size,
  };
}

/** Where a face usually is in a head-and-shoulders portrait: centered, a little above the middle. */
export function defaultFrame(width: number, height: number): FaceFrame {
  const size = Math.min(width, height) * 0.4;
  return clampFrame({ x: (width - size) / 2, y: height * 0.36 - size / 2, size }, width, height);
}

const LINEAR = Array.from({ length: 256 }, (_, value) => {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

export function toLab(r: number, g: number, b: number): Lab {
  const [lr, lg, lb] = [LINEAR[r] ?? 0, LINEAR[g] ?? 0, LINEAR[b] ?? 0];
  const curve = (value: number) => (value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116);
  const x = curve((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const y = curve(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const z = curve((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** Lightness counts for less than hue, so one surface in light and in shadow stays one color. */
export function distance(a: Lab, b: Lab): number {
  const [l, u, v] = [0.6 * (a[0] - b[0]), a[1] - b[1], a[2] - b[2]];
  return Math.sqrt(l * l + u * u + v * v);
}

/**
 * Distance from a pixel to a material's color when the pixel may show that material in shadow:
 * a darker pixel is compared with the color dimmed to its lightness, where it is less colorful too.
 */
function shadedDistance(pixel: Lab, color: Lab): number {
  if (pixel[0] >= color[0] || color[0] <= 0) return distance(pixel, color);
  const dim = Math.max(0, pixel[0]) / color[0];
  const [l, u, v] = [0.25 * (pixel[0] - color[0]), pixel[1] - dim * color[1], pixel[2] - dim * color[2]];
  return Math.sqrt(l * l + u * u + v * v);
}

const toHex = ({ r, g, b }: Color) => `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

/**
 * Opaque pixels of the part of `rect` that lies in the photo, thinned to at most `MAX_SAMPLES`.
 * `inside` is the share of the rectangle that is in the photo, `seen` how many pixels were looked at.
 */
function sample(image: PhotoPixels, rect: Rect): { samples: Sample[]; inside: number; seen: number } {
  const left = clamp(Math.floor(rect.x), 0, image.width);
  const top = clamp(Math.floor(rect.y), 0, image.height);
  const right = clamp(Math.ceil(rect.x + rect.width), 0, image.width);
  const bottom = clamp(Math.ceil(rect.y + rect.height), 0, image.height);
  const area = Math.max(0, right - left) * Math.max(0, bottom - top);
  const inside = rect.width > 0 && rect.height > 0 ? Math.min(1, area / (rect.width * rect.height)) : 0;
  const step = Math.max(1, Math.floor(Math.sqrt(area / MAX_SAMPLES)));
  const samples: Sample[] = [];
  let seen = 0;
  for (let y = top; y < bottom; y += step) {
    for (let x = left; x < right; x += step) {
      seen++;
      const index = (y * image.width + x) * 4;
      if ((image.data[index + 3] ?? 0) < 128) continue;
      const [r, g, b] = [image.data[index] ?? 0, image.data[index + 1] ?? 0, image.data[index + 2] ?? 0];
      samples.push({ r, g, b, lab: toLab(r, g, b) });
    }
  }
  return { samples, inside, seen };
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** The samples sorted into coarse bins (16 levels per channel), fullest first, each with its mean color. */
function histogram(samples: readonly Sample[]): Array<{ count: number; lab: Lab }> {
  const bins = new Map<number, { count: number; sum: [number, number, number] }>();
  for (const { r, g, b, lab } of samples) {
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) ?? { count: 0, sum: [0, 0, 0] };
    bin.count++;
    bin.sum[0] += lab[0];
    bin.sum[1] += lab[1];
    bin.sum[2] += lab[2];
    bins.set(key, bin);
  }
  return [...bins.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ count, sum }) => ({ count, lab: [sum[0] / count, sum[1] / count, sum[2] / count] as const }));
}

/**
 * The most common color among the samples: the median of the densest cluster. Unlike an average,
 * it is not pulled towards the minority (eyes, glasses, shadows, a logo on a shirt).
 */
function dominant(samples: readonly Sample[]): { color: Color; size: number } | null {
  if (samples.length < MIN_SAMPLES) return null;

  let best: Sample[] = [];
  for (const seed of histogram(samples).slice(0, 4)) {
    // A cluster can straddle several bins, so each seed is moved to the center of what surrounds it.
    let center = seed.lab;
    let members: Sample[] = [];
    for (let pass = 0; pass < 4; pass++) {
      members = samples.filter((item) => distance(item.lab, center) < CLUSTER_RADIUS);
      if (members.length === 0) break;
      const total = members.reduce<[number, number, number]>(
        (acc, { lab }) => [acc[0] + lab[0], acc[1] + lab[1], acc[2] + lab[2]],
        [0, 0, 0],
      );
      center = [total[0] / members.length, total[1] / members.length, total[2] / members.length];
    }
    if (members.length > best.length) best = members;
  }
  if (best.length === 0) return null;

  const [r, g, b] = [median(best.map((item) => item.r)), median(best.map((item) => item.g)), median(best.map((item) => item.b))];
  return { color: { r, g, b, lab: toLab(r, g, b) }, size: best.length };
}

/**
 * Colors that cover a good part of the photo's edge beside and above the head. Pixels of these
 * colors are taken for background wherever they appear.
 */
function backgroundColors(image: PhotoPixels, frame: FaceFrame): Lab[] {
  const band = Math.max(1, Math.round(Math.min(image.width, image.height) * 0.03));
  const chin = frame.y + frame.size;
  // The head itself often touches the top edge, so the stretch above it is left out.
  const headLeft = frame.x - 0.25 * frame.size;
  const headRight = frame.x + 1.25 * frame.size;
  const edge = [
    { x: 0, y: 0, width: headLeft, height: band },
    { x: headRight, y: 0, width: image.width - headRight, height: band },
    { x: 0, y: 0, width: band, height: chin },
    { x: image.width - band, y: 0, width: band, height: chin },
  ].flatMap((rect) => sample(image, rect).samples);
  if (edge.length < MIN_SAMPLES) return [];

  return histogram(edge)
    .filter(({ count }) => count >= Math.max(3, edge.length * 0.05))
    .slice(0, 12)
    .map(({ lab }) => lab);
}

/**
 * How far down hair runs in a strip beside the face, in frame heights below the top of the frame,
 * looking no lower than `lowest`. The run may begin as low as the ears, but it must then be
 * unbroken: a dark shoulder under short hair is not hair. Null when the strip is off the photo.
 */
function hairReach(image: PhotoPixels, strip: Rect, frame: FaceFrame, lowest: number, isHair: (lab: Lab) => boolean): number | null {
  const left = clamp(Math.floor(strip.x), 0, image.width);
  const right = clamp(Math.ceil(strip.x + strip.width), 0, image.width);
  if (right - left < Math.max(2, strip.width * 0.4)) return null;

  const top = clamp(Math.floor(strip.y), 0, image.height);
  const bottom = clamp(Math.ceil(frame.y + lowest * frame.size), 0, image.height);
  const stepX = Math.max(1, Math.floor((right - left) / 12));
  const stepY = Math.max(1, Math.floor(frame.size / 48));
  let reach = 0;
  let gap = 0;
  for (let y = top; y < bottom; y += stepY) {
    let hair = 0;
    let total = 0;
    for (let x = left; x < right; x += stepX) {
      total++;
      const index = (y * image.width + x) * 4;
      if ((image.data[index + 3] ?? 0) < 128) continue;
      if (isHair(toLab(image.data[index] ?? 0, image.data[index + 1] ?? 0, image.data[index + 2] ?? 0))) hair++;
    }
    if (hair >= total * 0.5) {
      reach = (y + stepY - frame.y) / frame.size;
      gap = 0;
    } else if (reach > 0) {
      gap += stepY;
      if (gap > frame.size * 0.15) break;
    } else if (y - frame.y > frame.size * HAIR_START) {
      break;
    }
  }
  return reach;
}

/**
 * The hair cut for hair that hangs `reach` frame heights below the top of the face frame.
 * Shorter cuts ("cropped", "bald") cannot be told from "short" this way and are left to the user.
 */
export function hairStyleFor(reach: number): Extract<HairStyle, "short" | "bob" | "long"> {
  if (reach < 0.7) return "short";
  if (reach < SHOULDERS) return "bob";
  return "long";
}

/**
 * Measures skin inside the frame, hair above and beside it, and clothing below it.
 * Each color is the dominant one of its region, ignoring transparent pixels, pixels that look
 * like the photo's background and (for hair and clothing) pixels that look like the skin.
 * The hair cut follows from how far hair of that color hangs down beside the face.
 */
export function analyzePhoto(image: PhotoPixels, frame: FaceFrame): PhotoReading {
  const reading: PhotoReading = { skin: null, hair: null, hairStyle: null, shirt: null, problems: {} };
  const usable =
    Number.isInteger(image.width) && Number.isInteger(image.height) && image.width > 0 && image.height > 0 &&
    image.data.length >= image.width * image.height * 4 &&
    [frame.x, frame.y, frame.size].every(Number.isFinite) && frame.size > 0;
  const regions = usable ? photoRegions(frame) : null;

  const face = regions ? sample(image, regions.skin) : null;
  const skin = face && face.inside >= 0.5 ? dominant(face.samples)?.color : undefined;
  if (!regions || !skin) {
    reading.problems.skin = !face
      ? "The photo has no readable pixels."
      : face.inside < 0.5
        ? "The frame is outside the photo."
        : "The area inside the frame is transparent.";
    const skipped = "Not read, because the face inside the frame could not be read.";
    reading.problems.hair = reading.problems.hairStyle = reading.problems.shirt = skipped;
    return reading;
  }
  reading.skin = toHex(skin);

  const background = backgroundColors(image, frame);
  const nearestBackground = (lab: Lab) => background.reduce((nearest, color) => Math.min(nearest, distance(lab, color)), Infinity);
  const standsOut = ({ lab }: Sample) => nearestBackground(lab) >= BACKGROUND_RADIUS && distance(lab, skin.lab) >= SKIN_RADIUS;

  const above = sample(image, regions.hair);
  const hairPixels = above.samples.filter(standsOut);
  const hairCluster = above.inside >= 0.5 ? dominant(hairPixels) : null;
  // Shadows on a bald head or a corner of the background leave a few stray pixels, not this many of one color.
  const hair = hairCluster && hairCluster.size >= above.seen * 0.28 ? hairCluster.color : null;
  if (hair) reading.hair = toHex(hair);
  else {
    reading.problems.hair = above.inside < 0.5
      ? "There is no room above the frame."
      : "No hair color stood out above the frame; it may match the skin or the background.";
    reading.problems.hairStyle = "Not read, because the hair color could not be read.";
  }

  const below = sample(image, regions.shirt);
  const clothPixels = below.samples.filter(standsOut);
  // Long hair can hang over the clothing; it is set aside unless the clothing has the hair's color.
  const withoutHair = hair ? clothPixels.filter(({ lab }) => distance(lab, hair.lab) >= HAIR_RADIUS) : clothPixels;
  const shirt = below.inside >= 0.25 && clothPixels.length >= below.seen * 0.25
    ? (dominant(withoutHair.length >= clothPixels.length * 0.35 ? withoutHair : clothPixels) ?? dominant(clothPixels))?.color
    : undefined;
  if (shirt) reading.shirt = toHex(shirt);
  else {
    reading.problems.shirt = below.inside < 0.25
      ? "There is no room below the frame."
      : "No clothing color stood out below the frame; it may match the skin or the background.";
  }

  if (hair) {
    // Hair that has the color of the clothing cannot be followed past the shoulders.
    const merges = shirt !== undefined && distance(hair.lab, shirt.lab) < MERGE_RADIUS;
    const isHair = (lab: Lab) => {
      const toHair = shadedDistance(lab, hair.lab);
      return (
        toHair < HAIR_RADIUS && toHair <= distance(lab, skin.lab) && toHair <= nearestBackground(lab) &&
        (!shirt || merges || toHair <= shadedDistance(lab, shirt.lab))
      );
    };
    const lowest = merges ? SHOULDERS : SIDE_HEIGHT;
    const reaches = regions.sides.flatMap((strip) => hairReach(image, strip, frame, lowest, isHair) ?? []);
    if (reaches.length === 0) reading.problems.hairStyle = "There is no room beside the frame.";
    else if (merges && reaches.some((reach) => reach >= SHOULDERS - 0.1)) {
      reading.problems.hairStyle = "Hair and clothing have the same color, so the hair could not be followed below the chin.";
    } else reading.hairStyle = hairStyleFor(reaches.reduce((sum, reach) => sum + reach, 0) / reaches.length);
  }
  return reading;
}

/** The look a reading gives. Parts that could not be read, and the trousers, stay as in `current`. */
export function lookFromReading(reading: PhotoReading, current: CustomLook): CustomLook {
  return {
    skin: reading.skin ?? current.skin,
    hair: reading.hair ?? current.hair,
    hairStyle: reading.hairStyle ?? current.hairStyle,
    shirt: reading.shirt ?? current.shirt,
    pants: current.pants,
  };
}
