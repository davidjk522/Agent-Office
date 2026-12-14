import type { Office, Point } from "@agent-office/shared";

/** Collision map of an office: `cells[y * width + x]` is 1 when the tile can be walked on. */
export type WalkGrid = { width: number; height: number; cells: Uint8Array };

/**
 * Everything is floor except room walls (minus the door) and solid furniture.
 * The open floor between rooms is the corridor network.
 */
export function buildWalkGrid(office: Office): WalkGrid {
  const { width, height } = office;
  const cells = new Uint8Array(width * height).fill(1);
  const block = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < width && y < height) cells[y * width + x] = 0;
  };

  for (const room of office.rooms) {
    const { x, y, width: w, height: h } = room.bounds;
    for (let dx = 0; dx < w; dx++) {
      block(x + dx, y);
      block(x + dx, y + h - 1);
    }
    for (let dy = 0; dy < h; dy++) {
      block(x, y + dy);
      block(x + w - 1, y + dy);
    }
  }
  for (const item of office.furniture) {
    if (!item.solid) continue;
    for (let dy = 0; dy < item.height; dy++) {
      for (let dx = 0; dx < item.width; dx++) block(item.x + dx, item.y + dy);
    }
  }
  for (const room of office.rooms) {
    const { x, y } = room.door;
    if (x >= 0 && y >= 0 && x < width && y < height) cells[y * width + x] = 1;
  }
  return { width, height, cells };
}

export function isWalkable(grid: WalkGrid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < grid.width && y < grid.height && grid.cells[y * grid.width + x] === 1;
}

/** Flood fill over 4-connected walkable tiles. Returns a mask with 1 for every reachable tile. */
export function reachableFrom(grid: WalkGrid, start: Point): Uint8Array {
  const seen = new Uint8Array(grid.width * grid.height);
  if (!isWalkable(grid, start.x, start.y)) return seen;

  const queue: number[] = [start.y * grid.width + start.x];
  seen[queue[0] ?? 0] = 1;
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head] ?? 0;
    const x = index % grid.width;
    const y = (index - x) / grid.width;
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ] as const) {
      if (!isWalkable(grid, nx, ny)) continue;
      const next = ny * grid.width + nx;
      if (seen[next] === 1) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }
  return seen;
}
