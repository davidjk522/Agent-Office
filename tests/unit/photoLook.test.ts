import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgent, generateOffice, parseAgentConfig, parseAgentInput } from "@agent-office/core";
import { AgentSchema, CHARACTER_IDS, DIRECTIONS, HAIR_STYLES, type Agent, type CustomLook, type Direction } from "@agent-office/shared";
import { OfficeStore } from "@agent-office/storage";
import { customLookKey } from "../../apps/desktop/renderer/src/game/assets/atlas";
import {
  analyzePhoto,
  clampFrame,
  defaultFrame,
  hairStyleFor,
  lookFromReading,
  photoRegions,
  type PhotoPixels,
} from "../../apps/desktop/renderer/src/game/assets/photoLook";
import { builtInLook, drawCharacter } from "../../apps/desktop/renderer/src/game/assets/placeholderAtlas";
import { NOW, sampleTeam } from "./helpers";

type Rgb = readonly [number, number, number];
const WALL: Rgb = [176, 196, 214];
const SKIN: Rgb = [224, 172, 138];
const BROWN: Rgb = [74, 50, 34];
const BLACK: Rgb = [24, 22, 26];
const GREEN: Rgb = [60, 140, 90];

const FRAME = { x: 70, y: 70, size: 60 };
const LOOK: CustomLook = { skin: "#e0ac8a", hair: "#4a3222", hairStyle: "bob", shirt: "#3c8c5a", pants: "#3b4a6b" };

/** A drawn head-and-shoulders portrait, 200 x 260, with the face exactly under `FRAME`. */
function portrait(options: {
  wall?: Rgb | null;
  hair?: Rgb | null;
  /** Where the hair beside the face begins and ends, in face heights from the top of the face. */
  hairFrom?: number;
  hairReach?: number;
  /** The hair beside the face, when it is in shadow there. */
  sideHair?: Rgb;
  shirt?: Rgb;
  /** Paints dark glasses and a mouth over the face, and a logo on the shirt. */
  details?: boolean;
} = {}): PhotoPixels {
  const { wall = WALL, hair = BROWN, hairFrom = 0, hairReach = 0.45, shirt = GREEN, details = false } = options;
  const sideHair = options.sideHair ?? hair;
  const width = 200;
  const height = 260;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed % 13) - 6;
  };
  const fill = (color: Rgb | null, x: number, y: number, w: number, h: number) => {
    if (!color) return;
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) {
      for (let column = Math.max(0, x); column < Math.min(width, x + w); column++) {
        const index = (row * width + column) * 4;
        data[index] = color[0] + noise();
        data[index + 1] = color[1] + noise();
        data[index + 2] = color[2] + noise();
        data[index + 3] = 255;
      }
    }
  };

  fill(wall, 0, 0, width, height);
  fill(shirt, 20, 152, 160, 108);
  fill(SKIN, 88, 126, 24, 30);
  fill(hair ?? SKIN, 64, 44, 72, 30);
  if (hair) {
    const [from, length] = [70 + Math.round(hairFrom * 60), Math.round((hairReach - hairFrom) * 60)];
    fill(sideHair, 58, from, 14, length);
    fill(sideHair, 128, from, 14, length);
  }
  fill(SKIN, 70, 70, 60, 60);
  if (details) {
    fill(BLACK, 80, 92, 16, 9);
    fill(BLACK, 104, 92, 16, 9);
    fill([150, 60, 70], 90, 116, 20, 5);
    fill([240, 240, 240], 84, 176, 32, 22);
  }
  return { data, width, height };
}

const rgb = (hex: string | null): number[] => (hex ? [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)) : []);
const expectColor = (hex: string | null, [r, g, b]: Rgb) => {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  const [red = -99, green = -99, blue = -99] = rgb(hex);
  expect(Math.max(Math.abs(red - r), Math.abs(green - g), Math.abs(blue - b))).toBeLessThanOrEqual(5);
};

describe("analyzePhoto", () => {
  it("reads skin inside the frame, hair above it and clothing below it", () => {
    const reading = analyzePhoto(portrait(), FRAME);
    expectColor(reading.skin, SKIN);
    expectColor(reading.hair, BROWN);
    expectColor(reading.shirt, GREEN);
    expect(reading.hairStyle).toBe("short");
    expect(reading.problems).toEqual({});
  });

  it("is not thrown off by glasses, a mouth or a logo, which an average would be", () => {
    const reading = analyzePhoto(portrait({ details: true }), FRAME);
    expectColor(reading.skin, SKIN);
    expectColor(reading.shirt, GREEN);
  });

  it("tells hair lengths apart by how far the hair hangs beside the face", () => {
    const style = (options: Parameters<typeof portrait>[0]) => analyzePhoto(portrait(options), FRAME).hairStyle;
    expect([0, 0.45, 1, 1.6].map((hairReach) => style({ hairReach }))).toEqual(["short", "short", "bob", "long"]);
    expect([0, 0.69, 0.7, 1.19, 1.2, 3].map(hairStyleFor)).toEqual(["short", "short", "bob", "bob", "long", "long"]);
    // Hair that lies flat on the head and only spreads out from the ears down, darker where it is in shadow.
    expect(style({ hairFrom: 0.4, hairReach: 1.6, sideHair: [37, 25, 17] })).toBe("long");
  });

  it("keeps hair and clothing apart, and says so when their color is the same", () => {
    const short = analyzePhoto(portrait({ hair: BLACK, shirt: BLACK }), FRAME);
    expect(short.hairStyle).toBe("short");
    expectColor(short.shirt, BLACK);

    // Long hair over a shirt of another color is not taken for the shirt, even when the shirt is as dark.
    expectColor(analyzePhoto(portrait({ hairReach: 1.7 }), FRAME).shirt, GREEN);
    expect(analyzePhoto(portrait({ hair: BLACK, hairReach: 1, shirt: [30, 40, 90] }), FRAME).hairStyle).toBe("bob");

    const merged = analyzePhoto(portrait({ hair: BLACK, hairReach: 1.5, shirt: BLACK }), FRAME);
    expect(merged.hairStyle).toBeNull();
    expect(merged.problems.hairStyle).toContain("same color");
    expectColor(merged.hair, BLACK);
  });

  it("reports hair it cannot tell from the skin or the background instead of guessing", () => {
    const bald = analyzePhoto(portrait({ hair: null }), FRAME);
    expect(bald).toMatchObject({ hair: null, hairStyle: null });
    expectColor(bald.skin, SKIN);
    expect(bald.problems.hair).toContain("No hair color stood out");
    expect(lookFromReading(bald, LOOK)).toEqual({ ...LOOK, skin: bald.skin, shirt: bald.shirt });

    const camouflaged = analyzePhoto(portrait({ hair: WALL }), FRAME);
    expect(camouflaged.hair).toBeNull();
    expect(analyzePhoto(portrait({ shirt: WALL }), FRAME).problems.shirt).toContain("No clothing color stood out");
  });

  it("reports the parts a frame at the edge of the photo leaves no room for", () => {
    const image = portrait();
    const top = analyzePhoto(image, { x: 70, y: 0, size: 60 });
    expect(top).toMatchObject({ hair: null, hairStyle: null, problems: { hair: "There is no room above the frame." } });
    expect(top.skin).not.toBeNull();

    const bottom = analyzePhoto(image, { x: 70, y: 200, size: 60 });
    expect(bottom).toMatchObject({ shirt: null, problems: { shirt: "There is no room below the frame." } });

    const outside = analyzePhoto(image, { x: 400, y: 400, size: 60 });
    expect(outside).toMatchObject({ skin: null, hair: null, hairStyle: null, shirt: null });
    expect(Object.keys(outside.problems).sort()).toEqual(["hair", "hairStyle", "shirt", "skin"]);
  });

  it("reads a cut-out on a transparent background, and nothing from a fully transparent image", () => {
    const cutOut = analyzePhoto(portrait({ wall: null }), FRAME);
    expectColor(cutOut.skin, SKIN);
    expectColor(cutOut.hair, BROWN);
    expectColor(cutOut.shirt, GREEN);

    const empty = analyzePhoto({ data: new Uint8ClampedArray(200 * 260 * 4), width: 200, height: 260 }, FRAME);
    expect(empty).toMatchObject({ skin: null, hair: null, hairStyle: null, shirt: null });
    expect(empty.problems.skin).toContain("transparent");
    expect(analyzePhoto({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, FRAME).skin).toBeNull();
  });
});

describe("face frame", () => {
  it("starts where a portrait's face usually is and stays inside the photo", () => {
    expect(defaultFrame(300, 400)).toEqual({ x: 90, y: 84, size: 120 });
    expect(clampFrame({ x: -50, y: 390, size: 120 }, 300, 400)).toEqual({ x: 0, y: 280, size: 120 });
    expect(clampFrame({ x: 10, y: 10, size: 9999 }, 300, 400)).toEqual({ x: 0, y: 10, size: 300 });
    expect(clampFrame({ x: Number.NaN, y: 10, size: 1 }, 300, 400)).toEqual({ x: 0, y: 10, size: 30 });
  });

  it("samples skin inside the frame, hair above it and clothing below it", () => {
    const { skin, hair, shirt } = photoRegions(FRAME);
    expect(skin.y).toBeGreaterThan(FRAME.y);
    expect(skin.y + skin.height).toBeLessThan(FRAME.y + FRAME.size);
    expect(hair.y).toBeLessThan(FRAME.y);
    expect(shirt.y).toBeGreaterThan(FRAME.y + FRAME.size);
  });
});

describe("custom look data", () => {
  const input = (appearance?: unknown) => ({ id: "coder", name: "Coder", role: "Developer", ...(appearance ? { appearance } : {}) });
  const parse = (raw: unknown, existing: Agent[] = []) => parseAgentConfig(raw, { now: NOW, existing });
  const custom = (raw: unknown) => {
    const result = parse([input({ characterId: "char-02", custom: raw })]);
    return result.ok ? [] : result.issues.map((issue) => issue.message);
  };

  it("accepts a complete look and rejects malformed ones with the path of the problem", () => {
    expect(custom(LOOK)).toEqual([]);
    expect(custom({ ...LOOK, skin: "pink" }).join()).toContain("agents[0].appearance.custom.skin");
    expect(custom({ ...LOOK, hairStyle: "mohawk" }).join()).toContain("agents[0].appearance.custom.hairStyle");
    expect(custom({ skin: LOOK.skin }).join()).toContain("agents[0].appearance.custom.hair");
    expect(custom("char-01")).not.toEqual([]);
    expect(parseAgentInput(input({ custom: { ...LOOK, pants: "#12345" } })).ok).toBe(false);
  });

  it("round-trips through a team export and leaves agents without a custom look unchanged", () => {
    const team = sampleTeam().map((agent) => (agent.id === "coder" ? { ...agent, appearance: { ...agent.appearance, custom: LOOK } } : agent));
    const imported = parse(JSON.parse(JSON.stringify({ agents: team })));
    expect(imported.ok && imported.value.map((agent) => agent.appearance)).toEqual(team.map((agent) => agent.appearance));
    expect(sampleTeam().every((agent) => AgentSchema.safeParse(agent).success && !("custom" in agent.appearance))).toBe(true);
  });

  it("keeps the custom look until a definition states another appearance", () => {
    const parsed = parseAgentInput(input({ custom: LOOK, color: "#112233" }));
    if (!parsed.ok) throw new Error("the definition should be valid");
    const withLook = buildAgent(parsed.value, NOW);
    expect(withLook.appearance).toEqual({ characterId: expect.any(String), color: "#112233", custom: LOOK });

    const reimported = parse([input()], [withLook]);
    expect(reimported.ok && reimported.value[0]?.appearance).toEqual(withLook.appearance);
    const builtIn = parse([input({ characterId: "char-05" })], [withLook]);
    expect(builtIn.ok && builtIn.value[0]?.appearance).toEqual({ characterId: "char-05" });
  });
});

describe("custom look storage", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const task of cleanup.splice(0).reverse()) task();
  });
  const tempDatabase = () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-office-look-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, "office.sqlite");
  };
  const snapshot = () => {
    const agents = sampleTeam();
    agents[1] = { ...agents[1]!, appearance: { characterId: "char-03", color: "#aa5500", custom: LOOK } };
    const { office, characters } = generateOffice(agents);
    return { agents, office, characters };
  };
  const reopen = (path: string) => {
    const store = new OfficeStore(path);
    cleanup.push(() => store.close());
    return store.loadSnapshot();
  };

  it("survives a restart, also in a database created before custom looks existed", () => {
    const path = tempDatabase();
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
      source TEXT NOT NULL, parent_agent_id TEXT, responsibilities TEXT NOT NULL, tools TEXT NOT NULL, status TEXT NOT NULL,
      current_task_id TEXT, character_id TEXT NOT NULL, color TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    legacy.close();

    const first = new OfficeStore(path);
    first.saveSnapshot(snapshot());
    first.close();
    expect(reopen(path)).toEqual(snapshot());
  });

  it("falls back to the built-in look when a stored custom look is damaged", () => {
    const path = tempDatabase();
    const first = new OfficeStore(path);
    first.saveSnapshot(snapshot());
    first.close();
    const database = new DatabaseSync(path);
    database.exec(`UPDATE agents SET custom_look = '{"skin":"oops"' WHERE custom_look IS NOT NULL`);
    database.close();
    expect(reopen(path)?.agents[1]?.appearance).toEqual({ characterId: "char-03", color: "#aa5500" });
  });
});

describe("custom look sprites", () => {
  /** The sprite as rows of colors, as a canvas would end up after the same paint calls. */
  const draw = (characterId: string, direction: Direction, frame: 0 | 1 | 2 = 0, shirt?: string, custom?: CustomLook) => {
    const pixels = Array.from({ length: 24 }, () => Array.from({ length: 16 }, () => ""));
    drawCharacter((color, x, y, w = 1, h = 1) => {
      for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) pixels[row]![column] = color;
    }, characterId, direction, frame, shirt, custom);
    return pixels;
  };
  const count = (pixels: string[][], color: string) => pixels.flat().filter((pixel) => pixel === color).length;

  it("draws a custom look with the same art as the built-in characters", () => {
    for (const id of CHARACTER_IDS) {
      for (const direction of DIRECTIONS) {
        for (const frame of [0, 1, 2] as const) {
          expect(draw("char-01", direction, frame, undefined, builtInLook(id))).toEqual(draw(id, direction, frame));
        }
      }
    }
  });

  it("uses the look's colors, lets the shirt color override it and grows hair with the style", () => {
    const front = draw("char-01", "down", 0, undefined, LOOK);
    for (const color of [LOOK.skin, LOOK.hair, LOOK.shirt, LOOK.pants]) expect(count(front, color)).toBeGreaterThan(0);
    const recolored = draw("char-01", "down", 0, "#ff00ff", LOOK);
    expect([count(recolored, LOOK.shirt), count(recolored, "#ff00ff")]).toEqual([0, count(front, LOOK.shirt)]);

    // Styles are listed shortest first: bald has no hair and no longer style has less than a shorter one.
    for (const direction of DIRECTIONS) {
      const hair = HAIR_STYLES.map((hairStyle) => count(draw("char-01", direction, 0, undefined, { ...LOOK, hairStyle }), LOOK.hair));
      expect(hair[0]).toBe(0);
      expect(hair[1]).toBeGreaterThan(0);
      expect(hair).toEqual([...hair].sort((a, b) => a - b));
      expect(hair[4]).toBeGreaterThan(hair[3]!);
    }
  });

  it("gives equal looks one cache key and different looks different ones", () => {
    expect(customLookKey({ ...LOOK, skin: "#E0AC8A" })).toBe(customLookKey(LOOK));
    expect(customLookKey({ ...LOOK, hairStyle: "long" })).not.toBe(customLookKey(LOOK));
    expect(customLookKey(undefined)).toBe("");
  });
});
