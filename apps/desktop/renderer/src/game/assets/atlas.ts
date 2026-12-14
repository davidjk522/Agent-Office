import type { Texture } from "pixi.js";
import type { AgentAction, AgentStatus, Direction, FurnitureType, RoomCategory } from "@agent-office/shared";

/**
 * Everything the game engine knows about artwork. The engine only asks for sprites by meaning,
 * so the placeholder art can be replaced by real sprite sheets by providing another atlas.
 *
 * Conventions:
 * - Floor and wall textures are one tile (TILE_SIZE square) and tile seamlessly.
 * - Furniture and character textures are anchored at the bottom of their footprint and may be
 *   taller than it, so they overlap whatever is behind them.
 */
export interface SpriteAtlas {
  floor(kind: RoomCategory | "corridor"): Texture;
  wall(part: "top" | "side" | "bottom"): Texture;
  doormat(): Texture;
  /** Texture for a piece of furniture covering `widthTiles` x `heightTiles` tiles. */
  furniture(type: FurnitureType, widthTiles: number, heightTiles: number): Texture;
  /**
   * Character sprite for a `CHARACTER_IDS` entry; unknown ids must still return a sprite.
   * `frame` 0 is standing; 1 and 2 are the two steps of the walk cycle.
   */
  character(characterId: string, direction: Direction, shirtColor?: string, frame?: 0 | 1 | 2): Texture;
  status(status: AgentStatus): Texture;
  /** A small bubble shown above a character's head, or null when the action has none. */
  actionIcon(action: AgentAction): Texture | null;
  destroy(): void;
}
