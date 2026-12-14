import type { Point } from "@agent-office/shared";
import { isWalkable, type WalkGrid } from "../office/walkGrid";

/**
 * A* over 4-connected walkable tiles. Returns the tiles to step on after `from`, ending with
 * `to`; an empty array when already there; null when `to` cannot be reached.
 * The start tile itself does not have to be walkable.
 */
export function findPath(grid: WalkGrid, from: Point, to: Point): Point[] | null {
  if (!isWalkable(grid, to.x, to.y)) return null;
  if (from.x === to.x && from.y === to.y) return [];
  const { width, height } = grid;
  if (from.x < 0 || from.y < 0 || from.x >= width || from.y >= height) return null;

  const size = width * height;
  const start = from.y * width + from.x;
  const goal = to.y * width + to.x;
  const cost = new Int32Array(size).fill(-1);
  const estimate = new Int32Array(size);
  const cameFrom = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const heap: number[] = [];
  const priority = (index: number) => estimate[index] ?? 0;

  const push = (index: number) => {
    heap.push(index);
    let child = heap.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      const a = heap[parent] as number;
      const b = heap[child] as number;
      if (priority(a) <= priority(b)) break;
      heap[parent] = b;
      heap[child] = a;
      child = parent;
    }
  };
  const pop = (): number => {
    const top = heap[0] as number;
    const last = heap.pop() as number;
    if (heap.length > 0) {
      heap[0] = last;
      let parent = 0;
      for (;;) {
        const left = parent * 2 + 1;
        const right = left + 1;
        let smallest = parent;
        if (left < heap.length && priority(heap[left] as number) < priority(heap[smallest] as number)) smallest = left;
        if (right < heap.length && priority(heap[right] as number) < priority(heap[smallest] as number)) smallest = right;
        if (smallest === parent) break;
        const swap = heap[parent] as number;
        heap[parent] = heap[smallest] as number;
        heap[smallest] = swap;
        parent = smallest;
      }
    }
    return top;
  };

  cost[start] = 0;
  estimate[start] = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  push(start);

  while (heap.length > 0) {
    const current = pop();
    if (current === goal) {
      const path: Point[] = [];
      for (let index = goal; index !== start; index = cameFrom[index] as number) {
        path.push({ x: index % width, y: Math.floor(index / width) });
      }
      return path.reverse();
    }
    if (closed[current] === 1) continue;
    closed[current] = 1;

    const x = current % width;
    const y = (current - x) / width;
    const nextCost = (cost[current] as number) + 1;
    for (const [nx, ny] of [
      [x, y - 1],
      [x + 1, y],
      [x, y + 1],
      [x - 1, y],
    ] as const) {
      if (!isWalkable(grid, nx, ny)) continue;
      const next = ny * width + nx;
      const known = cost[next] as number;
      if (closed[next] === 1 || (known !== -1 && known <= nextCost)) continue;
      cost[next] = nextCost;
      cameFrom[next] = current;
      estimate[next] = nextCost + Math.abs(to.x - nx) + Math.abs(to.y - ny);
      push(next);
    }
  }
  return null;
}
