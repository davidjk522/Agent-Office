import { CORRIDOR_WIDTH, OFFICE_MARGIN, type Bounds, type Point } from "@agent-office/shared";

type Size = { width: number; height: number };

/** True when two rooms overlap or are closer than `gap` tiles. */
export function tooClose(a: Bounds, b: Bounds, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap &&
    b.y < a.y + a.height + gap
  );
}

/**
 * Deterministic grid layout: rooms fill a near-square grid row by row. Column widths and row
 * heights follow the largest room in them, and corridors separate every cell.
 */
export function placeOnGrid(sizes: readonly Size[]): Point[] {
  if (sizes.length === 0) return [];
  const cols = Math.ceil(Math.sqrt(sizes.length));
  const colWidths: number[] = [];
  const rowHeights: number[] = [];
  sizes.forEach((size, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    colWidths[col] = Math.max(colWidths[col] ?? 0, size.width);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, size.height);
  });

  const offsets = (lengths: readonly number[]) => {
    const result: number[] = [];
    let cursor = OFFICE_MARGIN;
    for (const length of lengths) {
      result.push(cursor);
      cursor += length + CORRIDOR_WIDTH;
    }
    return result;
  };
  const colX = offsets(colWidths);
  const rowY = offsets(rowHeights);

  return sizes.map((size, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const slack = (colWidths[col] ?? size.width) - size.width;
    return { x: (colX[col] ?? OFFICE_MARGIN) + Math.floor(slack / 2), y: rowY[row] ?? OFFICE_MARGIN };
  });
}

/** First free position, scanning top to bottom then left to right, inside `maxWidth` tiles. */
export function findFreeSpot(size: Size, placed: readonly Bounds[], maxWidth: number): Point {
  const lastX = Math.max(OFFICE_MARGIN, maxWidth - OFFICE_MARGIN - size.width);
  for (let y = OFFICE_MARGIN; ; y++) {
    for (let x = OFFICE_MARGIN; x <= lastX; x++) {
      const candidate = { x, y, width: size.width, height: size.height };
      if (!placed.some((other) => tooClose(candidate, other, CORRIDOR_WIDTH))) return { x, y };
    }
  }
}
