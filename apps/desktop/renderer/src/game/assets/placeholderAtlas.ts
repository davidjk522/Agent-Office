import { Texture } from "pixi.js";
import {
  CHARACTER_IDS,
  TILE_SIZE,
  type AgentAction,
  type AgentStatus,
  type Direction,
  type FurnitureType,
  type RoomCategory,
} from "@agent-office/shared";
import type { SpriteAtlas } from "./atlas";

/** Fills a pixel rectangle. */
type Paint = (color: string, x: number, y: number, width?: number, height?: number) => void;

const T = TILE_SIZE;

function shade(hex: string, factor: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) =>
    Math.max(0, Math.min(255, Math.round(((value >> shift) & 0xff) * factor)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

const CARPETS: Record<Exclude<RoomCategory, "management">, string> = {
  research: "#7fa67a",
  development: "#6f8fb8",
  review: "#c9a25f",
  testing: "#9a83b8",
  general: "#c2b08f",
  meeting: "#6fa8a3",
};

const STATUS_COLORS: Record<AgentStatus, string> = {
  idle: "#9aa5b1",
  working: "#4fc36b",
  waiting: "#f2c14e",
  error: "#e5534b",
  completed: "#4a9df0",
  offline: "#5a5f6a",
  unknown: "#b9b2c7",
};

type CharacterLook = { skin: string; hair: string; shirt: string; pants: string; hairStyle: 0 | 1 | 2 };

const LOOKS: Record<(typeof CHARACTER_IDS)[number], CharacterLook> = {
  "char-01": { skin: "#f2c9a0", hair: "#4a3222", shirt: "#d9574c", pants: "#3b4a6b", hairStyle: 0 },
  "char-02": { skin: "#e0a878", hair: "#1f1b24", shirt: "#4c8fd9", pants: "#4a4458", hairStyle: 1 },
  "char-03": { skin: "#f6d7b8", hair: "#c9793a", shirt: "#57b36a", pants: "#5a4636", hairStyle: 2 },
  "char-04": { skin: "#b97a4f", hair: "#2b1d16", shirt: "#e0b23f", pants: "#34506a", hairStyle: 0 },
  "char-05": { skin: "#f2c9a0", hair: "#e3c56a", shirt: "#9a63c9", pants: "#3f3f52", hairStyle: 1 },
  "char-06": { skin: "#8f5a3a", hair: "#15131a", shirt: "#3fb6b0", pants: "#5b5360", hairStyle: 2 },
  "char-07": { skin: "#f6d7b8", hair: "#8a8f9c", shirt: "#e07a9a", pants: "#2f4a44", hairStyle: 0 },
  "char-08": { skin: "#d9a070", hair: "#7a2f2a", shirt: "#f08a3c", pants: "#3b3f5c", hairStyle: 1 },
};

const DEFAULT_LOOK = LOOKS["char-01"];

function paintFloor(paint: Paint, kind: RoomCategory | "corridor"): void {
  if (kind === "corridor") {
    paint("#cfc8b8", 0, 0, T, T);
    paint("#dad4c6", 0, 0, T, 1);
    paint("#dad4c6", 0, 0, 1, T);
    paint("#bbb3a1", 0, T - 1, T, 1);
    paint("#bbb3a1", T - 1, 0, 1, T);
    return;
  }
  if (kind === "management") {
    paint("#b9834f", 0, 0, T, T);
    for (let y = 3; y < T; y += 4) paint("#9c6a3c", 0, y, T, 1);
    for (let row = 0; row < 4; row++) paint("#9c6a3c", row % 2 === 0 ? 5 : 12, row * 4, 1, 3);
    return;
  }
  const base = CARPETS[kind];
  paint(base, 0, 0, T, T);
  const dark = shade(base, 0.92);
  const light = shade(base, 1.06);
  for (const [x, y] of [[2, 3], [9, 1], [13, 6], [5, 10], [11, 13], [1, 14], [7, 7]] as const) paint(dark, x, y);
  for (const [x, y] of [[6, 2], [14, 11], [3, 8], [10, 5]] as const) paint(light, x, y);
}

function paintWall(paint: Paint, part: "top" | "side" | "bottom"): void {
  const cap = "#5b5470";
  if (part === "top") {
    paint("#ded3bd", 0, 0, T, T);
    paint(cap, 0, 0, T, 5);
    paint("#6d6685", 0, 0, T, 1);
    paint("#c7bca6", 0, 5, T, 1);
    paint("#8a7a66", 0, T - 2, T, 2);
    return;
  }
  paint(cap, 0, 0, T, T);
  if (part === "bottom") {
    paint("#6d6685", 0, 0, T, 1);
    paint("#48425a", 0, T - 2, T, 2);
  } else {
    paint("#6d6685", 0, 0, 1, T);
    paint("#48425a", T - 1, 0, 1, T);
  }
}

function paintDoormat(paint: Paint): void {
  paintFloor(paint, "corridor");
  paint("#48425a", 0, 0, 1, T);
  paint("#48425a", T - 1, 0, 1, T);
  paint("#6f4530", 2, 4, 12, 8);
  paint("#8c5a3c", 3, 5, 10, 6);
  for (let x = 4; x < 12; x += 2) paint("#a26b48", x, 7, 1, 2);
}

/** Painters receive the footprint size in pixels; `height` is the full texture height. */
const FURNITURE: Record<FurnitureType, { extra: number; paint(paint: Paint, width: number, height: number): void }> = {
  desk: {
    // The laptop lid rises above the footprint so it covers the lap of whoever sits behind it.
    extra: 6,
    paint(paint, width) {
      paint("#c98f52", 0, 6, width, 10);
      paint("#dba569", 0, 6, width, 1);
      paint("#9c6a3c", 0, 15, width, 1);
      paint("#8a5a33", 0, 16, width, 6);
      paint("#6f4628", 0, 21, width, 1);
      paint("#6f4628", 0, 16, 1, 6);
      paint("#6f4628", width - 1, 16, 1, 6);
      paint("#2a2e3d", 3, 0, 10, 7);
      paint("#3a3f52", 4, 1, 8, 5);
      paint("#8fd3ff", 7, 3, 2, 1);
      paint("#f3efe4", width - 14, 9, 5, 4);
      paint("#b9b3a5", width - 13, 10, 3, 1);
      paint("#e8e4da", width - 6, 8, 3, 4);
      paint("#7a4a2a", width - 5, 9, 1, 2);
    },
  },
  chair: {
    extra: 4,
    paint(paint) {
      paint("#2c4368", 2, 0, 12, 13);
      paint("#4a6fa5", 3, 1, 10, 11);
      paint("#5f86bf", 3, 1, 10, 1);
      paint("#3b5a8a", 2, 13, 12, 4);
      paint("#2c2f3a", 3, 17, 2, 3);
      paint("#2c2f3a", 11, 17, 2, 3);
    },
  },
  table: {
    extra: 0,
    paint(paint, width, height) {
      paint("#b98652", 0, 0, width, height - 6);
      paint("#d1a06a", 0, 0, width, 1);
      paint("#d1a06a", 0, 0, 1, height - 6);
      paint("#9c6a3c", width - 1, 0, 1, height - 6);
      paint("#7d5230", 0, height - 6, width, 6);
      paint("#5f3d22", 0, height - 1, width, 1);
      for (let x = 10; x < width - 8; x += 16) {
        paint("#f3efe4", x, 5, 6, 8);
        paint("#b9b3a5", x + 1, 7, 4, 1);
        paint("#b9b3a5", x + 1, 9, 4, 1);
      }
    },
  },
  plant: {
    extra: 8,
    paint(paint) {
      paint("#3f8f4f", 4, 6, 8, 11);
      paint("#4aa35c", 2, 9, 12, 5);
      paint("#4aa35c", 6, 2, 4, 6);
      paint("#6cc27a", 6, 4, 1, 2);
      paint("#6cc27a", 4, 10, 2, 1);
      paint("#6cc27a", 10, 8, 1, 2);
      paint("#2f6f3c", 8, 12, 1, 4);
      paint("#c97a4b", 4, 17, 8, 2);
      paint("#b5653a", 5, 19, 6, 5);
      paint("#8f4c2a", 5, 23, 6, 1);
    },
  },
  bookshelf: {
    extra: 10,
    paint(paint) {
      paint("#5f3d22", 0, 0, T, 26);
      paint("#7a5230", 1, 1, 14, 24);
      const books = ["#d9574c", "#4c8fd9", "#e0b23f", "#57b36a", "#9a63c9", "#f08a3c", "#3fb6b0"];
      [2, 10, 18].forEach((top, shelf) => {
        paint("#3d2716", 1, top, 14, 6);
        for (let slot = 0; slot < 7; slot++) {
          const lean = (slot + shelf) % 3 === 0 ? 1 : 0;
          paint(books[(slot + shelf * 2) % books.length] ?? "#d9574c", 1 + slot * 2, top + lean, 2, 6 - lean);
        }
      });
    },
  },
  "server-rack": {
    extra: 10,
    paint(paint) {
      paint("#1f2330", 1, 0, 14, 26);
      paint("#2f3442", 2, 1, 12, 24);
      for (let row = 0; row < 5; row++) {
        const y = 2 + row * 4.5;
        paint("#3d4354", 3, Math.round(y), 10, 3);
        paint(row % 2 === 0 ? "#5dff8a" : "#ffc857", 4, Math.round(y) + 1, 1, 1);
        paint("#5dff8a", 6, Math.round(y) + 1, 1, 1);
        paint("#6b7387", 9, Math.round(y) + 1, 3, 1);
      }
    },
  },
  whiteboard: {
    extra: 8,
    paint(paint, width) {
      paint("#6b6b76", 4, 16, 2, 8);
      paint("#6b6b76", width - 6, 16, 2, 8);
      paint("#8e8e99", 1, 0, width - 2, 17);
      paint("#f4f6f8", 2, 1, width - 4, 15);
      paint("#4c8fd9", 5, 4, 10, 1);
      paint("#4c8fd9", 5, 7, 14, 1);
      paint("#d9574c", 5, 10, 8, 1);
      paint("#57b36a", width - 11, 4, 5, 5);
      paint("#f4f6f8", width - 10, 5, 3, 3);
    },
  },
  cabinet: {
    extra: 8,
    paint(paint) {
      paint("#6d7680", 1, 0, 14, 24);
      paint("#9aa3ad", 2, 1, 12, 22);
      paint("#b3bcc6", 2, 1, 12, 1);
      for (const y of [8, 15]) paint("#6d7680", 2, y, 12, 1);
      for (const y of [4, 11, 19]) paint("#4d545c", 6, y, 4, 1);
    },
  },
  "water-cooler": {
    extra: 10,
    paint(paint) {
      paint("#7fbfe0", 5, 0, 6, 10);
      paint("#9fd8f5", 6, 1, 4, 8);
      paint("#d6f0fc", 6, 2, 1, 4);
      paint("#a9b1b8", 4, 10, 8, 16);
      paint("#e9edf0", 5, 11, 6, 14);
      paint("#4c8fd9", 6, 14, 1, 2);
      paint("#d9574c", 9, 14, 1, 2);
      paint("#a9b1b8", 5, 19, 6, 1);
    },
  },
  sofa: {
    extra: 6,
    // Drawn for either orientation: the backrest runs along the top edge.
    paint(paint, width, height) {
      paint("#7a3f52", 0, 0, width, height);
      paint("#9a5169", 1, 1, width - 2, 7);
      paint("#b8657f", 1, 1, width - 2, 1);
      paint("#a85a73", 2, 8, width - 4, height - 11);
      if (width > T) paint("#7a3f52", Math.floor(width / 2), 8, 1, height - 11);
      paint("#8a4860", 0, 6, 2, height - 8);
      paint("#8a4860", width - 2, 6, 2, height - 8);
      paint("#5c2f3e", 0, height - 3, width, 3);
    },
  },
  computer: {
    extra: 8,
    paint(paint) {
      paint("#6f4628", 0, 14, T, 10);
      paint("#8a5a33", 0, 14, T, 2);
      paint("#2a2e3d", 2, 1, 12, 10);
      paint("#1b2b3a", 3, 2, 10, 8);
      paint("#5dff8a", 4, 3, 5, 1);
      paint("#8fd3ff", 4, 5, 7, 1);
      paint("#8fd3ff", 4, 7, 4, 1);
      paint("#2a2e3d", 7, 11, 2, 2);
      paint("#3a3f52", 4, 13, 8, 1);
      paint("#d7d2c4", 3, 16, 8, 3);
      paint("#b9b3a5", 12, 16, 2, 3);
    },
  },
  lamp: {
    extra: 12,
    paint(paint) {
      paint("#f6e2a0", 4, 0, 8, 2);
      paint("#f2c14e", 3, 2, 10, 6);
      paint("#fff3c4", 5, 3, 6, 3);
      paint("#6b6b76", 7, 8, 2, 16);
      paint("#4d4d57", 4, 24, 8, 3);
      paint("#3a3a42", 4, 26, 8, 1);
    },
  },
  rug: {
    extra: 0,
    paint(paint, width, height) {
      paint("#b5653a", 1, 1, width - 2, height - 2);
      paint("#d98a5a", 3, 3, width - 6, height - 6);
      paint("#f2c14e", 5, 5, width - 10, height - 10);
      paint("#d98a5a", 7, 7, width - 14, height - 14);
      for (let x = 2; x < width - 2; x += 3) {
        paint("#8f4c2a", x, 0, 1, 1);
        paint("#8f4c2a", x, height - 1, 1, 1);
      }
    },
  },
};

function paintCharacter(paint: Paint, look: CharacterLook, direction: Direction, frame: 0 | 1 | 2): void {
  const { skin, hair, shirt, pants } = look;
  const liftLeft = frame === 1 ? 1 : 0;
  const liftRight = frame === 2 ? 1 : 0;
  paint("rgba(0, 0, 0, 0.22)", 3, 22, 10, 2);
  paint("#2c2630", 4, 21 - liftLeft, 3, 2);
  paint("#2c2630", 9, 21 - liftRight, 3, 2);
  paint(pants, 5, 17, 2, 4 - liftLeft);
  paint(pants, 9, 17, 2, 4 - liftRight);

  paint(shirt, 4, 10, 8, 7);
  paint(shade(shirt, 0.82), 4, 16, 8, 1);
  paint(shirt, 3, 11, 1, 4);
  paint(shirt, 12, 11, 1, 4);
  paint(skin, 3, 15, 1, 1);
  paint(skin, 12, 15, 1, 1);

  paint(skin, 4, 2, 8, 8);
  paint(shade(skin, 0.88), 4, 9, 8, 1);

  if (direction === "up") {
    paint(hair, 4, 1, 8, look.hairStyle === 2 ? 6 : 8);
    paint(hair, 3, 2, 1, 5);
    paint(hair, 12, 2, 1, 5);
    return;
  }

  const sideLength = look.hairStyle === 1 ? 7 : look.hairStyle === 0 ? 4 : 2;
  paint(hair, 4, 1, 8, look.hairStyle === 2 ? 2 : 3);
  paint(hair, 3, 2, 1, sideLength);
  paint(hair, 12, 2, 1, sideLength);
  if (direction === "left") paint(hair, 9, 2, 3, 7);
  if (direction === "right") paint(hair, 4, 2, 3, 7);

  const eye = "#2c2630";
  if (direction !== "right") paint(eye, direction === "left" ? 5 : 6, 6, 1, 2);
  if (direction !== "left") paint(eye, direction === "right" ? 10 : 9, 6, 1, 2);
}

/** 7x7 glyphs for the bubble above a character; `#` is a painted pixel. */
const ACTION_GLYPHS: Partial<Record<AgentAction, { color: string; rows: readonly string[] }>> = {
  typing: { color: "#3b5a8a", rows: ["       ", "# # # #", " # # # ", "# # # #", "       ", " ##### ", "       "] },
  reading: { color: "#8a5a33", rows: ["       ", "### ###", "# ### #", "# # # #", "# # # #", "### ###", "       "] },
  searching: { color: "#2f6f3c", rows: [" ###   ", "#   #  ", "#   #  ", "#   #  ", " ###   ", "    ## ", "     ##"] },
  running_command: { color: "#2c2630", rows: ["       ", "#      ", " #     ", "  #    ", " #     ", "#  ####", "       "] },
  talking: { color: "#4a6fa5", rows: ["       ", "       ", "       ", "#  #  #", "#  #  #", "       ", "       "] },
  celebrating: { color: "#e0a81f", rows: ["   #   ", "   #   ", "#######", " ##### ", " ## ## ", "##   ##", "       "] },
  debugging: { color: "#d63a31", rows: ["  ###  ", "  ###  ", "  ###  ", "   #   ", "       ", "  ###  ", "  ###  "] },
  waiting: { color: "#b8862b", rows: ["#######", " #   # ", "  # #  ", "   #   ", "  # #  ", " #   # ", "#######"] },
};

function paintActionIcon(paint: Paint, glyph: { color: string; rows: readonly string[] }): void {
  paint("#2c2630", 1, 0, 9, 11);
  paint("#2c2630", 0, 1, 11, 9);
  paint("#fff8e7", 1, 1, 9, 9);
  paint("#2c2630", 4, 11, 3, 1);
  paint("#2c2630", 5, 12, 1, 1);
  glyph.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "#") paint(glyph.color, x + 2, y + 2);
    }
  });
}

function paintStatus(paint: Paint, status: AgentStatus): void {
  paint("#2c2630", 1, 0, 5, 7);
  paint("#2c2630", 0, 1, 7, 5);
  paint("#fff8e7", 1, 1, 5, 5);
  paint(STATUS_COLORS[status], 2, 2, 3, 3);
}

const previews = new Map<string, string>();

/** A data URL of a character sprite, for use in ordinary HTML (pickers, lists). */
export function characterPreviewUrl(characterId: string, shirtColor?: string): string {
  const key = `${characterId}:${shirtColor ?? ""}`;
  const cached = previews.get(key);
  if (cached !== undefined) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 24;
  const context = canvas.getContext("2d");
  if (!context) return "";
  const look = (LOOKS as Record<string, CharacterLook>)[characterId] ?? DEFAULT_LOOK;
  paintCharacter(
    (color, x, y, w = 1, h = 1) => {
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
    },
    shirtColor ? { ...look, shirt: shirtColor } : look,
    "down",
    0,
  );
  const url = canvas.toDataURL();
  previews.set(key, url);
  return url;
}

/**
 * Temporary pixel art drawn in code. Every sprite is cached, so each texture exists once no
 * matter how many tiles or characters use it.
 */
export function createPlaceholderAtlas(): SpriteAtlas {
  const cache = new Map<string, Texture>();

  const texture = (key: string, width: number, height: number, draw: (paint: Paint) => void): Texture => {
    const cached = cache.get(key);
    if (cached) return cached;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("A 2D canvas context is required to draw the placeholder sprites.");
    draw((color, x, y, w = 1, h = 1) => {
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
    });

    const created = Texture.from(canvas);
    created.source.scaleMode = "nearest";
    cache.set(key, created);
    return created;
  };

  return {
    floor: (kind) => texture(`floor:${kind}`, T, T, (paint) => paintFloor(paint, kind)),
    wall: (part) => texture(`wall:${part}`, T, T, (paint) => paintWall(paint, part)),
    doormat: () => texture("doormat", T, T, paintDoormat),
    furniture(type, widthTiles, heightTiles) {
      const sprite = FURNITURE[type];
      const width = widthTiles * T;
      const height = heightTiles * T + sprite.extra;
      return texture(`furniture:${type}:${widthTiles}x${heightTiles}`, width, height, (paint) =>
        sprite.paint(paint, width, height),
      );
    },
    character(characterId, direction, shirtColor, frame = 0) {
      const look = (LOOKS as Record<string, CharacterLook>)[characterId] ?? DEFAULT_LOOK;
      const dressed = shirtColor ? { ...look, shirt: shirtColor } : look;
      return texture(`character:${characterId}:${direction}:${shirtColor ?? ""}:${frame}`, 16, 24, (paint) =>
        paintCharacter(paint, dressed, direction, frame),
      );
    },
    status: (status) => texture(`status:${status}`, 7, 7, (paint) => paintStatus(paint, status)),
    actionIcon(action) {
      const glyph = ACTION_GLYPHS[action];
      return glyph ? texture(`action:${action}`, 11, 13, (paint) => paintActionIcon(paint, glyph)) : null;
    },
    destroy() {
      for (const cached of cache.values()) cached.destroy(true);
      cache.clear();
    },
  };
}
