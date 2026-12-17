import { CHARACTER_IDS, CONCEPT_SPRITE_HEIGHT, CONCEPT_SPRITE_WIDTH, type Direction } from "@agent-office/shared";
import type { ConceptSprite, PictureConcept } from "../../../../electron/characterConcepts";
import type { ActiveConcept } from "../../../../electron/ipc/ambient";

/** Fills a pixel rectangle. */
export type Paint = (color: string, x: number, y: number, width?: number, height?: number) => void;

export function shade(hex: string, factor: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) =>
    Math.max(0, Math.min(255, Math.round(((value >> shift) & 0xff) * factor)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/** Identifies a concept. A picture concept never changes once saved, so its id is enough. */
export const conceptKey = (concept: ActiveConcept): string => (typeof concept === "string" ? concept : concept.id);

const INK = "#2c2630";
const SHADOW = "rgba(0, 0, 0, 0.22)";

// --- Claude mode: one small terracotta creature, varied by shade and what it wears ---

type Outfit = "scarf" | "headphones" | "glasses" | "beanie" | "bow" | "crown" | "sprout" | "tie";
type ClaudeVariant = { body: string; outfit: Outfit; accent: string };

const CLAUDES: Record<(typeof CHARACTER_IDS)[number], ClaudeVariant> = {
  "char-01": { body: "#d97757", outfit: "scarf", accent: "#f3ede0" },
  "char-02": { body: "#e08f6b", outfit: "headphones", accent: "#4c8fd9" },
  "char-03": { body: "#c9694a", outfit: "glasses", accent: "#fff8e7" },
  "char-04": { body: "#e3a07f", outfit: "beanie", accent: "#3f8f6f" },
  "char-05": { body: "#d4825c", outfit: "bow", accent: "#e65686" },
  "char-06": { body: "#b85c40", outfit: "crown", accent: "#f2c14e" },
  "char-07": { body: "#dc8a74", outfit: "sprout", accent: "#5cb864" },
  "char-08": { body: "#cc7446", outfit: "tie", accent: "#7a5bc0" },
};

/** Paints a 16x24 frame. `accent` recolors what the character wears, as it does the shirt of a classic character. */
export function paintClaude(paint: Paint, characterId: string, direction: Direction, frame: 0 | 1 | 2, accent?: string): void {
  const variant = (CLAUDES as Record<string, ClaudeVariant>)[characterId] ?? CLAUDES["char-01"];
  const { body, outfit } = variant;
  const wear = accent || variant.accent;
  const dark = shade(body, 0.78);
  const front = direction === "down";
  const back = direction === "up";
  // How far the face is turned: the features slide towards the side the character looks at.
  const turn = direction === "left" ? -2 : direction === "right" ? 2 : 0;

  paint(SHADOW, 2, 22, 12, 2);
  // Four legs; two of them step at a time.
  [4, 6, 9, 11].forEach((x, leg) => {
    const lifted = frame !== 0 && leg % 2 === frame - 1 ? 1 : 0;
    paint(dark, x, 19, 1, 4 - lifted);
  });

  paint(body, 3, 10, 10, 9);
  paint(shade(body, 1.1), 3, 10, 10, 1);
  paint(dark, 3, 18, 10, 1);
  const swing = frame === 1 ? -1 : frame === 2 ? 1 : 0;
  if (direction !== "right") paint(body, 1, 14 + swing, 2, 2);
  if (direction !== "left") paint(body, 13, 14 - swing, 2, 2);

  const eyes = [5 + turn, 10 + turn].filter((x) => x >= 3 && x <= 12);
  if (!back) for (const x of eyes) paint(INK, x, 12, 1, 2);

  switch (outfit) {
    case "scarf":
      paint(wear, 3, 16, 10, 1);
      if (!back) paint(wear, 10 + (turn < 0 ? -6 : 0), 17, 2, 2);
      break;
    case "headphones":
      paint(INK, 3, 9, 10, 1);
      paint(INK, 2, 10, 1, 1);
      paint(INK, 13, 10, 1, 1);
      if (direction !== "right") paint(wear, 2, 11, front || back ? 1 : 2, 3);
      if (direction !== "left") paint(wear, front || back ? 13 : 12, 11, front || back ? 1 : 2, 3);
      break;
    case "glasses":
      if (back) break;
      paint(INK, Math.max(3, 4 + turn), 12, Math.min(8, 9 - Math.abs(turn)), 1);
      for (const x of eyes) {
        const left = Math.max(3, Math.min(10, x - 1));
        paint(INK, left, 11, 3, 4);
        paint(wear, left + 1, 12, 1, 2);
      }
      break;
    case "beanie":
      paint(wear, 4, 7, 8, 3);
      paint(shade(wear, 0.8), 3, 9, 10, 1);
      paint("#fff8e7", 7, 5, 2, 2);
      break;
    case "bow": {
      const x = back ? 4 : 9 + (turn < 0 ? -5 : 0);
      paint(wear, x, 7, 2, 3);
      paint(wear, x + 3, 7, 2, 3);
      paint(shade(wear, 0.75), x + 2, 8, 1, 2);
      break;
    }
    case "crown":
      paint(wear, 5, 8, 6, 2);
      for (const x of [5, 7, 10]) paint(wear, x, 6, 1, 2);
      paint(shade(wear, 0.8), 5, 9, 6, 1);
      break;
    case "sprout":
      paint(shade(wear, 0.75), 7, 7, 1, 3);
      paint(wear, 4, 6, 3, 2);
      paint(wear, 8, 5, 3, 2);
      break;
    case "tie":
      if (back) {
        paint(wear, 3, 15, 10, 1);
        break;
      }
      paint(wear, 7 + turn, 15, 2, 1);
      paint(wear, 7 + turn, 16, 2, 2);
      paint(shade(wear, 0.75), 7 + turn, 18, 2, 1);
      break;
  }
}

// --- Characters made from a picture ---

const W = CONCEPT_SPRITE_WIDTH;
const H = CONCEPT_SPRITE_HEIGHT;
/** Height of the band at the bottom that steps when the character walks. */
const FEET = 6;
/** Pixels this close to the outline keep their color when the face is removed for the back view. */
const RIM = 2;

/** The picture character an agent with this built-in character id is shown as. A small cast repeats. */
export function pictureCharacter(concept: PictureConcept, characterId: string): ConceptSprite {
  const index = Math.max(0, (CHARACTER_IDS as readonly string[]).indexOf(characterId));
  return concept.characters[index % concept.characters.length]!;
}

/**
 * The sprite as palette indices (-1 is transparent) seen from a direction. A picture shows one side
 * only, so the others are made from it: sideways the features slide towards that side, and from
 * behind they are covered with the color that surrounds them. The silhouette never changes.
 */
export function pictureView(sprite: ConceptSprite, direction: Direction): number[] {
  const front = [...sprite.pixels].map((sign) => (sign === "." ? -1 : Number.parseInt(sign, 36)));
  if (direction === "down") return front;
  return direction === "up" ? backOf(front) : turned(front, direction);
}

function turned(front: readonly number[], direction: "left" | "right"): number[] {
  const view = [...front];
  for (let y = 0; y < H; y++) {
    const row = front.slice(y * W, (y + 1) * W);
    const first = row.findIndex((index) => index >= 0);
    const last = W - 1 - [...row].reverse().findIndex((index) => index >= 0);
    const span = last - first;
    if (span < 4) continue;
    // The outermost pixels are the outline and stay; everything between them is squeezed to one side.
    for (let x = first + 1; x < last; x++) {
      if (row[x]! < 0) continue;
      const at = (x - first) / span;
      const from = direction === "left" ? at ** 0.62 : 1 - (1 - at) ** 0.62;
      const source = row[first + Math.min(span - 1, Math.max(1, Math.round(from * span)))]!;
      if (source >= 0) view[y * W + x] = source;
    }
  }
  return view;
}

function backOf(front: readonly number[]): number[] {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : front[y * W + x]!);
  /** Steps to the nearest transparent pixel, up to just past the rim. */
  const inside = (x: number, y: number) => {
    for (let dy = -RIM; dy <= RIM; dy++) for (let dx = -RIM; dx <= RIM; dx++) if (at(x + dx, y + dy) < 0) return false;
    return true;
  };
  const view = [...front];
  for (let y = 0; y < H; y++) {
    const counts = new Map<number, number>();
    for (let row = y - 2; row <= y + 2; row++) {
      for (let x = 0; x < W; x++) if (inside(x, row)) counts.set(at(x, row), (counts.get(at(x, row)) ?? 0) + 1);
    }
    const cover = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (cover === undefined) continue;
    for (let x = 0; x < W; x++) if (inside(x, y)) view[y * W + x] = cover;
  }
  return view;
}

/** Paints a 32x48 frame. */
export function paintPicture(paint: Paint, sprite: ConceptSprite, direction: Direction, frame: 0 | 1 | 2): void {
  const view = pictureView(sprite, direction);
  paint(SHADOW, 5, H - 4, W - 10, 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // A step lifts one half of the feet: that half is drawn from two rows further down.
      const lifted = y >= H - 2 - FEET && frame !== 0 && (x < W / 2) === (frame === 1);
      const index = lifted ? (y + 2 < H ? view[(y + 2) * W + x]! : -1) : view[y * W + x]!;
      const color = index < 0 ? undefined : sprite.palette[index];
      if (color) paint(color, x, y);
    }
  }
}
