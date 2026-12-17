import type { FurnitureRotation, FurnitureType } from "@agent-office/shared";

export const FURNITURE_CATEGORIES = [
  "Desks",
  "Chairs",
  "Computers",
  "Bookshelves",
  "Meeting tables",
  "Whiteboards",
  "Plants",
  "Sofas",
  "Cabinets",
  "Decorations",
  "Trophies",
] as const;

export type FurnitureSpec = {
  type: FurnitureType;
  label: string;
  category: (typeof FURNITURE_CATEGORIES)[number];
  /** Footprint in tiles before rotation. */
  width: number;
  height: number;
  /** Solid furniture blocks movement. */
  solid: boolean;
  rotatable: boolean;
  /** The sprite atlas key; the same as the type for the built-in art. */
  asset: string;
  /** What a character can do with it, if anything. A desk is a workstation with its own seat. */
  interaction?: "work" | "sit" | "meet";
};

const spec = (
  type: FurnitureType,
  label: string,
  category: FurnitureSpec["category"],
  width: number,
  height: number,
  options: Partial<Pick<FurnitureSpec, "solid" | "rotatable" | "interaction">> = {},
): FurnitureSpec => ({ type, label, category, width, height, solid: true, rotatable: false, asset: type, ...options });

/** Everything that can be placed in build mode. */
export const FURNITURE_CATALOG: Record<FurnitureType, FurnitureSpec> = {
  desk: spec("desk", "Desk with chair", "Desks", 2, 1, { interaction: "work" }),
  chair: spec("chair", "Chair", "Chairs", 1, 1, { solid: false, interaction: "sit" }),
  computer: spec("computer", "Computer", "Computers", 1, 1),
  "server-rack": spec("server-rack", "Server rack", "Computers", 1, 1),
  bookshelf: spec("bookshelf", "Bookshelf", "Bookshelves", 1, 1),
  table: spec("table", "Meeting table", "Meeting tables", 3, 2, { rotatable: true, interaction: "meet" }),
  whiteboard: spec("whiteboard", "Whiteboard", "Whiteboards", 2, 1),
  plant: spec("plant", "Plant", "Plants", 1, 1),
  sofa: spec("sofa", "Sofa", "Sofas", 2, 1, { rotatable: true, interaction: "sit" }),
  cabinet: spec("cabinet", "Cabinet", "Cabinets", 1, 1),
  "water-cooler": spec("water-cooler", "Water cooler", "Decorations", 1, 1),
  lamp: spec("lamp", "Floor lamp", "Decorations", 1, 1),
  coffee: spec("coffee", "Coffee machine", "Decorations", 1, 1),
  conveyor: spec("conveyor", "Build conveyor", "Decorations", 3, 1),
  "gold-keyboard": spec("gold-keyboard", "Golden keyboard", "Trophies", 1, 1),
  "safety-sign": spec("safety-sign", "Safety first", "Trophies", 1, 1),
  monstera: spec("monstera", "Giant monstera", "Trophies", 1, 1),
  rug: spec("rug", "Rug", "Decorations", 2, 2, { solid: false }),
};

/** The tiles a piece covers when rotated: quarter turns swap width and height. */
export function footprintOf(type: FurnitureType, rotation: FurnitureRotation = 0): { width: number; height: number } {
  const { width, height } = FURNITURE_CATALOG[type];
  return rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height };
}
