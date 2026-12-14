import { Container, Graphics, Sprite, Text, TilingSprite } from "pixi.js";
import { TILE_SIZE, type Agent, type CharacterState, type Office, type Room } from "@agent-office/shared";
import type { SpriteAtlas } from "../assets/atlas";
import { CharacterSprite } from "../entities/CharacterSprite";

export type OfficeSceneData = {
  office: Office;
  agents: readonly Agent[];
  characters: readonly CharacterState[];
};

const T = TILE_SIZE;

/**
 * The display tree of one office. Layers, bottom to top: floors, walls, depth-sorted entities
 * (furniture and characters), room signs.
 */
export class OfficeScene extends Container {
  readonly characters = new Map<string, CharacterSprite>();
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  private readonly entities = new Container();

  constructor(data: OfficeSceneData, atlas: SpriteAtlas) {
    super();
    const { office } = data;
    this.pixelWidth = office.width * T;
    this.pixelHeight = office.height * T;

    const floors = new Container();
    const walls = new Container();
    const signs = new Container();
    this.entities.sortableChildren = true;
    this.addChild(floors, walls, this.entities, signs);

    floors.addChild(
      new TilingSprite({ texture: atlas.floor("corridor"), width: this.pixelWidth, height: this.pixelHeight }),
    );
    for (const room of office.rooms) {
      const { x, y, width, height } = room.bounds;
      const floor = new TilingSprite({
        texture: atlas.floor(room.category),
        width: (width - 2) * T,
        height: (height - 2) * T,
      });
      floor.position.set((x + 1) * T, (y + 1) * T);
      floors.addChild(floor);
      this.addWalls(walls, room, atlas);
      signs.addChild(this.createSign(room));
    }

    for (const item of office.furniture) {
      const sprite = new Sprite(atlas.furniture(item.type, item.width, item.height));
      sprite.anchor.set(0, 1);
      sprite.position.set(item.x * T, (item.y + item.height) * T);
      // A chair sits just behind whoever occupies its tile.
      sprite.zIndex = sprite.y - (item.type === "chair" ? 1 : 0);
      this.entities.addChild(sprite);
    }

    const agentsById = new Map(data.agents.map((agent) => [agent.id, agent]));
    for (const state of data.characters) {
      const agent = agentsById.get(state.agentId);
      if (!agent) continue;
      const character = new CharacterSprite(agent, state, atlas);
      this.characters.set(agent.id, character);
      this.entities.addChild(character);
    }
  }

  update(timeMs: number): void {
    for (const character of this.characters.values()) character.update(timeMs);
  }

  private addWalls(layer: Container, room: Room, atlas: SpriteAtlas): void {
    const { x, y, width, height } = room.bounds;
    const place = (texture: ReturnType<SpriteAtlas["wall"]>, tileX: number, tileY: number) => {
      const sprite = new Sprite(texture);
      sprite.position.set(tileX * T, tileY * T);
      layer.addChild(sprite);
    };
    for (let dx = 0; dx < width; dx++) {
      place(atlas.wall("top"), x + dx, y);
      const isDoor = room.door.x === x + dx && room.door.y === y + height - 1;
      place(isDoor ? atlas.doormat() : atlas.wall("bottom"), x + dx, y + height - 1);
    }
    for (let dy = 1; dy < height - 1; dy++) {
      for (const tileX of [x, x + width - 1]) {
        const isDoor = room.door.x === tileX && room.door.y === y + dy;
        place(isDoor ? atlas.doormat() : atlas.wall("side"), tileX, y + dy);
      }
    }
  }

  private createSign(room: Room): Container {
    const sign = new Container();
    const label = new Text({
      text: room.name,
      style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 7, fontWeight: "700", fill: 0xfff8e7 },
      resolution: 6,
    });
    label.anchor.set(0.5);
    const width = label.width + 8;
    const plate = new Graphics()
      .rect(-width / 2, -6, width, 12)
      .fill(room.locked ? 0xb8862b : 0x2c2630)
      .rect(-width / 2 + 1, -5, width - 2, 10)
      .fill(0x3d3650);
    sign.addChild(plate, label);
    sign.position.set(Math.round((room.bounds.x + room.bounds.width / 2) * T), room.bounds.y * T + T / 2 + 1);
    return sign;
  }
}
