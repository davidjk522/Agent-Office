import { useState } from "react";
import { CHARACTER_IDS } from "@agent-office/shared";
import type { ConceptRequest } from "../../../electron/characterConcepts";
import type { ActiveConcept } from "../../../electron/ipc/ambient";
import { characterPreviewUrl } from "../game/assets/placeholderAtlas";
import { useOfficeStore } from "../store/officeStore";
import { ConceptStudio } from "./ConceptStudio";

/** Chooses what all characters are drawn as. Nothing about the agents themselves changes. */
export function ConceptSection() {
  const { active, concepts } = useOfficeStore((state) => state.concepts);
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = concepts.find((concept) => concept.id === active);

  const act = async (request: ConceptRequest) => {
    setConfirming(false);
    setError(await useOfficeStore.getState().conceptAct(request));
  };
  const options: Array<{ id: string; name: string; concept: ActiveConcept }> = [
    { id: "classic", name: "Classic", concept: "classic" },
    { id: "claude", name: "Claude mode", concept: "claude" },
    ...concepts.map((concept) => ({ id: concept.id, name: concept.name, concept })),
  ];

  return (
    <section className="stack" data-testid="concepts">
      <div className="row spread">
        <h2>Character concept</h2>
        <button type="button" onClick={() => setCreating(true)}>New from picture…</button>
      </div>
      <div className="concept-grid" role="radiogroup" aria-label="Character concept">
        {options.map(({ id, name, concept }) => (
          <button key={id} type="button" role="radio" aria-checked={active === id} aria-label={name}
            className={active === id ? "concept selected" : "concept"} onClick={() => void act({ action: "activate", id })}>
            <span className="concept-cast">
              {CHARACTER_IDS.slice(0, typeof concept === "string" ? 4 : Math.min(4, concept.characters.length)).map((character) => (
                <img key={character} src={characterPreviewUrl(character, undefined, "down", 0, undefined, concept)} alt="" width={32} height={48} />
              ))}
            </span>
            <span className="concept-name">{name}</span>
          </button>
        ))}
      </div>
      {own && (
        <div className="row">
          <button type="button" onClick={() => confirming ? void act({ action: "remove", id: own.id }) : setConfirming(true)}>
            {confirming ? `Click again to delete "${own.name}"` : "Delete this concept"}
          </button>
          {confirming && <button type="button" onClick={() => setConfirming(false)}>Keep it</button>}
        </div>
      )}
      {error && <p className="errors" role="alert">{error}</p>}
      {creating && <ConceptStudio onClose={() => setCreating(false)} />}
    </section>
  );
}
