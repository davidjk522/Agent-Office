/** Three original round characters with outlines on a white page, two of them white themselves. */
export const CAST_WIDTH = 600;
export const CAST_HEIGHT = 240;

type Color = readonly [number, number, number];
const INK: Color = [60, 42, 40];
const CAST = [
  { x: 110, body: [255, 255, 255], top: [255, 255, 255], cheek: [250, 170, 190] },
  { x: 300, body: [255, 255, 255], top: [120, 165, 220], cheek: [250, 170, 190] },
  { x: 490, body: [250, 225, 140], top: [250, 225, 140], cheek: [240, 150, 130] },
] as const satisfies ReadonlyArray<{ x: number; body: Color; top: Color; cheek: Color }>;

export function castColorAt(x: number, y: number): Color {
  for (const { x: center, body, top, cheek } of CAST) {
    const dx = x - center;
    const within = (cx: number, cy: number, rx: number, ry: number) => ((dx - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    const shape = (grow: number) => within(0, 105, 68 + grow, 58 + grow) || within(0, 160, 48 + grow, 42 + grow) ||
      within(-42, 50, 18 + grow, 20 + grow) || within(42, 50, 18 + grow, 20 + grow) ||
      within(-22, 200, 16 + grow, 14 + grow) || within(22, 200, 16 + grow, 14 + grow);
    if (!shape(5)) continue;
    if (!shape(0)) return INK;
    if (within(-24, 108, 7, 9) || within(24, 108, 7, 9) || within(0, 122, 6, 3)) return INK;
    if (within(-42, 124, 11, 7) || within(42, 124, 11, 7)) return cheek;
    return y < 85 && Math.abs(dx) > 14 ? top : body;
  }
  return [255, 255, 255];
}
