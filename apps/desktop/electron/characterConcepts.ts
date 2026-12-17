import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CONCEPT_SPRITE_HEIGHT, CONCEPT_SPRITE_WIDTH, MAX_CONCEPTS, MAX_CONCEPT_CHARACTERS } from "@agent-office/shared";

/**
 * A character seen from the front, as indexed pixels. `pixels` has one sign per pixel, row by row:
 * "." is transparent, otherwise the base-36 index of a color in `palette`.
 */
export const ConceptSpriteSchema = z.object({
  palette: z.array(z.string().regex(/^#[0-9a-f]{6}$/)).min(1).max(36),
  pixels: z.string().length(CONCEPT_SPRITE_WIDTH * CONCEPT_SPRITE_HEIGHT).regex(/^[.0-9a-z]+$/),
}).refine(({ palette, pixels }) => [...pixels].every((sign) => sign === "." || Number.parseInt(sign, 36) < palette.length),
  "a pixel uses a color that is not in the palette");

/** A user's own cast of characters, made from pictures. Only the sprites are kept, never the pictures. */
export const PictureConceptSchema = z.object({
  id: z.string().regex(/^concept-[a-z0-9-]{1,64}$/),
  name: z.string().trim().min(1, "Give the concept a name.").max(40),
  characters: z.array(ConceptSpriteSchema).min(1, "A concept needs at least one character.").max(MAX_CONCEPT_CHARACTERS),
});

const StateSchema = z.object({
  /** "classic", "claude" or the id of a picture concept. */
  active: z.string(),
  concepts: z.array(PictureConceptSchema).max(MAX_CONCEPTS),
});

export const ConceptRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("load") }),
  z.object({ action: z.literal("activate"), id: z.string() }),
  /** Adds a concept and shows it. */
  z.object({ action: z.literal("add"), name: PictureConceptSchema.shape.name, characters: PictureConceptSchema.shape.characters }),
  z.object({ action: z.literal("remove"), id: z.string() }),
]);

export type ConceptSprite = z.infer<typeof ConceptSpriteSchema>;
export type PictureConcept = z.infer<typeof PictureConceptSchema>;
export type ConceptState = z.infer<typeof StateSchema>;
export type ConceptRequest = z.infer<typeof ConceptRequest>;

const EMPTY: ConceptState = { active: "classic", concepts: [] };

/**
 * Keeps how the characters are drawn in a file of its own. It is presentation only, so it is not
 * an engine setting: those are copied into every state push and every stored snapshot.
 */
export class CharacterConcepts {
  private readonly file: string;
  private state: ConceptState;

  constructor(folder: string, private readonly newId: () => string = () => `concept-${crypto.randomUUID()}`) {
    this.file = path.join(folder, "character-concepts.json");
    this.state = this.read();
  }

  handle(raw: unknown): ConceptState {
    const parsed = ConceptRequest.safeParse(raw);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid request.");
    const request = parsed.data;
    const { active, concepts } = this.state;
    switch (request.action) {
      case "load":
        break;
      case "activate":
        if (!this.exists(request.id, concepts)) throw new Error("That concept no longer exists.");
        this.save({ active: request.id, concepts });
        break;
      case "add": {
        if (concepts.length >= MAX_CONCEPTS) throw new Error(`At most ${MAX_CONCEPTS} concepts can be kept. Delete one first.`);
        const concept = { id: this.newId(), name: request.name, characters: request.characters };
        this.save({ active: concept.id, concepts: [...concepts, concept] });
        break;
      }
      case "remove":
        this.save({
          active: active === request.id ? "classic" : active,
          concepts: concepts.filter((concept) => concept.id !== request.id),
        });
        break;
    }
    return this.state;
  }

  private exists(id: string, concepts: readonly PictureConcept[]): boolean {
    return id === "classic" || id === "claude" || concepts.some((concept) => concept.id === id);
  }

  private read(): ConceptState {
    if (!existsSync(this.file)) return EMPTY;
    try {
      const state = StateSchema.parse(JSON.parse(readFileSync(this.file, "utf8")));
      return this.exists(state.active, state.concepts) ? state : { ...state, active: "classic" };
    } catch (error) {
      console.error(`The character concepts could not be read: ${error instanceof Error ? error.message : String(error)}`);
      // Set aside rather than overwritten by the next change.
      try {
        renameSync(this.file, `${this.file}.broken`);
      } catch {
        // The file stays where it is; the office works without it.
      }
      return EMPTY;
    }
  }

  /** Nothing changes in memory unless it was written. */
  private save(state: ConceptState): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const draft = `${this.file}.tmp`;
    writeFileSync(draft, JSON.stringify(state));
    renameSync(draft, this.file);
    this.state = state;
  }
}
