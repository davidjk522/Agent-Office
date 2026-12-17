import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARACTER_IDS, CONCEPT_SPRITE_HEIGHT, CONCEPT_SPRITE_WIDTH, DIRECTIONS, MAX_CONCEPTS } from "@agent-office/shared";
import { CharacterConcepts, ConceptSpriteSchema, type ConceptSprite } from "../../apps/desktop/electron/characterConcepts";
import { paintClaude, paintPicture, pictureCharacter, pictureView } from "../../apps/desktop/renderer/src/game/assets/conceptArt";
import { castFromBox, castFromPicture } from "../../apps/desktop/renderer/src/game/assets/pictureCast";
import { CAST_HEIGHT, CAST_WIDTH, castColorAt } from "../fixtures/cast-picture";

const W = CONCEPT_SPRITE_WIDTH;
const H = CONCEPT_SPRITE_HEIGHT;

const picture = (colorAt: (x: number, y: number) => readonly number[], width = CAST_WIDTH, height = CAST_HEIGHT) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r = 0, g = 0, b = 0, a = 255] = colorAt(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return { data, width, height };
};
const used = (sprite: ConceptSprite, view: readonly number[]) => new Set(view.filter((index) => index >= 0).map((index) => sprite.palette[index]));
const near = (hex: string | undefined, [r, g, b]: readonly [number, number, number]) => hex !== undefined &&
  [r, g, b].every((channel, at) => Math.abs(Number.parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16) - channel) < 24);

describe("characters from a picture", () => {
  const cast = castFromPicture(picture(castColorAt));

  it("finds each outlined character, white ones on white included, in reading order", () => {
    expect(cast).toHaveLength(3);
    cast.forEach(({ box }, index) => {
      expect(box.x + box.width / 2).toBeCloseTo([110, 300, 490][index]!, -1);
    });
    for (const { sprite } of cast) expect(ConceptSpriteSchema.safeParse(sprite).success).toBe(true);
    // The belly of the first is white and solid, not a hole.
    const belly = pictureView(cast[0]!.sprite, "down")[34 * W + W / 2]!;
    expect(near(cast[0]!.sprite.palette[belly], [255, 255, 255])).toBe(true);
  });

  it("keeps outline, eyes and cheeks at sprite size", () => {
    for (const { sprite } of cast) {
      const colors = [...used(sprite, pictureView(sprite, "down"))];
      expect(colors.some((color) => near(color, [60, 42, 40]))).toBe(true);
    }
    const first = [...used(cast[0]!.sprite, pictureView(cast[0]!.sprite, "down"))];
    expect(first.some((color) => near(color, [250, 170, 190]))).toBe(true);
  });

  it("turns the face sideways, hides it from behind and keeps the silhouette", () => {
    const { sprite } = cast[0]!;
    const front = pictureView(sprite, "down");
    const ink = sprite.palette.findIndex((color) => near(color, [60, 42, 40]));
    const eyes = (view: readonly number[]) => view.flatMap((index, at) => {
      const x = at % W;
      const y = Math.floor(at / W);
      return index === ink && x > 6 && x < W - 7 && y > 22 && y < 32 ? [x] : [];
    });
    const middle = (view: readonly number[]) => eyes(view).reduce((sum, x) => sum + x, 0) / eyes(view).length;
    expect(eyes(front).length).toBeGreaterThan(2);
    expect(middle(pictureView(sprite, "left"))).toBeLessThan(middle(front) - 1);
    expect(middle(pictureView(sprite, "right"))).toBeGreaterThan(middle(front) + 1);
    expect(eyes(pictureView(sprite, "up"))).toEqual([]);
    for (const direction of DIRECTIONS) {
      expect(pictureView(sprite, direction).map((index) => index >= 0)).toEqual(front.map((index) => index >= 0));
    }
  });

  it("copes with a large, noisy picture on a shaded background", () => {
    const scale = 4 / 3;
    let seed = 7;
    const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 14; };
    const noisy = picture((x, y) => {
      const color = castColorAt(Math.floor(x / scale), Math.floor(y / scale));
      const paper = color[0] === 255 && color[2] === 255 && castColorAt(Math.floor(x / scale), 0)[0] === 255;
      // Shade everything from top to bottom, as a photographed page would be.
      const light = paper ? 1 - 0.12 * (y / 320) : 1;
      return color.map((channel) => channel * light + noise());
    }, 800, 320);
    expect(castFromPicture(noisy)).toHaveLength(3);
  });

  it("uses the transparency of a cut-out picture", () => {
    const cut = picture((x, y) => [20, 120, 60, Math.hypot(x - 100, y - 100) < 60 ? 255 : 0], 200, 200);
    expect(castFromPicture(cut)).toHaveLength(1);
  });

  it("finds nothing in a picture without a background, and still makes a character from a box", () => {
    const busy = picture((x, y) => [(x * 37 + y * 91) % 256, (x * 83) % 256, (y * 59) % 256], 160, 160);
    expect(castFromPicture(busy)).toEqual([]);
    const marked = castFromBox(busy, { x: 20, y: 20, width: 80, height: 100 });
    expect(marked).not.toBeNull();
    expect(ConceptSpriteSchema.safeParse(marked!.sprite).success).toBe(true);
    expect(castFromBox(busy, { x: 20, y: 20, width: 3, height: 3 })).toBeNull();
  });

  it("separates one character from its neighbours with a box", () => {
    const marked = castFromBox(picture(castColorAt), { x: 205, y: 10, width: 190, height: 225 })!;
    expect(marked.box.x).toBeGreaterThan(220);
    expect([...used(marked.sprite, pictureView(marked.sprite, "down"))].some((color) => near(color, [120, 165, 220]))).toBe(true);
  });

  it("gives every agent a character even when the cast is small", () => {
    const concept = { id: "concept-a", name: "A", characters: cast.map(({ sprite }) => sprite) };
    expect(CHARACTER_IDS.map((id) => concept.characters.indexOf(pictureCharacter(concept, id)))).toEqual([0, 1, 2, 0, 1, 2, 0, 1]);
    expect(pictureCharacter(concept, "unknown")).toBe(concept.characters[0]);
  });
});

describe("concept sprites", () => {
  type Draw = (paint: (color: string, x: number, y: number, width?: number, height?: number) => void) => void;
  const pixelsOf = (width: number, height: number, draw: Draw) => {
    const pixels = Array<string>(width * height).fill("");
    draw((color, x, y, w = 1, h = 1) => {
      expect(x >= 0 && y >= 0 && x + w <= width && y + h <= height, `${x},${y} ${w}x${h}`).toBe(true);
      for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) pixels[row * width + column] = color;
    });
    return pixels.join("|");
  };

  it("draws eight different Claudes inside their frame, recolored by the agent's color", () => {
    for (const direction of DIRECTIONS) {
      const all = CHARACTER_IDS.map((id) => pixelsOf(16, 24, (paint) => paintClaude(paint, id, direction, 0)));
      expect(new Set(all).size).toBe(CHARACTER_IDS.length);
    }
    for (const id of CHARACTER_IDS) {
      const frames = ([0, 1, 2] as const).map((frame) => pixelsOf(16, 24, (paint) => paintClaude(paint, id, "down", frame)));
      expect(new Set(frames).size).toBe(3);
      expect(pixelsOf(16, 24, (paint) => paintClaude(paint, id, "down", 0, "#12ab34"))).toContain("#12ab34");
    }
  });

  it("steps when a picture character walks", () => {
    const { sprite } = castFromPicture(picture(castColorAt))[0]!;
    const frames = ([0, 1, 2] as const).map((frame) => pixelsOf(W, H, (paint) => paintPicture(paint, sprite, "down", frame)));
    expect(new Set(frames).size).toBe(3);
  });
});

describe("stored concepts", () => {
  let folder: string;
  const file = () => path.join(folder, "character-concepts.json");
  const sprite: ConceptSprite = { palette: ["#ffffff"], pixels: "0".repeat(W * H) };
  beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), "concepts-")); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); vi.restoreAllMocks(); });

  it("starts classic, keeps a new concept and its choice, and falls back when it is removed", () => {
    const concepts = new CharacterConcepts(folder);
    expect(concepts.handle({ action: "load" })).toEqual({ active: "classic", concepts: [] });
    const { active } = concepts.handle({ action: "add", name: " Mine ", characters: [sprite] });
    const again = new CharacterConcepts(folder);
    expect(again.handle({ action: "load" })).toEqual({ active, concepts: [{ id: active, name: "Mine", characters: [sprite] }] });
    expect(again.handle({ action: "activate", id: "claude" }).active).toBe("claude");
    again.handle({ action: "activate", id: active });
    expect(again.handle({ action: "remove", id: active })).toEqual({ active: "classic", concepts: [] });
  });

  it("refuses unusable requests without changing anything", () => {
    const concepts = new CharacterConcepts(folder);
    expect(() => concepts.handle({ action: "activate", id: "concept-none" })).toThrow("no longer exists");
    expect(() => concepts.handle({ action: "add", name: " ", characters: [sprite] })).toThrow("name");
    expect(() => concepts.handle({ action: "add", name: "x", characters: [] })).toThrow("at least one");
    expect(() => concepts.handle({ action: "add", name: "x", characters: [{ ...sprite, pixels: "1".repeat(W * H) }] })).toThrow("palette");
    expect(existsSync(file())).toBe(false);
    for (let count = 0; count < MAX_CONCEPTS; count++) concepts.handle({ action: "add", name: "x", characters: [sprite] });
    expect(() => concepts.handle({ action: "add", name: "x", characters: [sprite] })).toThrow("At most");
  });

  it("sets an unreadable file aside instead of overwriting it", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    writeFileSync(file(), "{ broken");
    expect(new CharacterConcepts(folder).handle({ action: "load" }).active).toBe("classic");
    expect(readFileSync(`${file()}.broken`, "utf8")).toBe("{ broken");
  });
});
