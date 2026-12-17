import { useEffect } from "react";
import { FURNITURE_CATALOG, FURNITURE_CATEGORIES, type EngineCommand } from "@agent-office/core";
import { ROOM_CATEGORIES, ROOM_NAMES, type FurnitureRotation, type FurnitureType, type RoomCategory } from "@agent-office/shared";
import { useOfficeStore, type BuildTool } from "../store/officeStore";

const TOOLS: ReadonlyArray<readonly [BuildTool, string, string]> = [
  ["select", "Select / move", "Drag furniture or a room to move it. Drag a wall to resize the room."],
  ["place", "Place", "Click inside a room to place the chosen furniture."],
  ["room", "New room", "Drag a rectangle on free floor to build a room."],
  ["delete", "Remove", "Click a piece of furniture to remove it."],
];
const WORK_CATEGORIES = ROOM_CATEGORIES.filter((category) => category !== "meeting");

/** Tools, catalog and selection details for build mode. */
export function BuildPanel() {
  const build = useOfficeStore((state) => state.build);
  const office = useOfficeStore((state) => state.office);
  const unlocked = useOfficeStore((state) => state.unlocked);
  const agents = useOfficeStore((state) => state.floorAgents);
  const { setBuild, run } = useOfficeStore.getState();
  const apply = (command: EngineCommand) => void run(command).then((result) => setBuild({ message: result.ok ? null : result.errors.join(" ") }));

  const selectedFurniture = build.selection?.kind === "furniture" ? office?.furniture.find((item) => item.id === build.selection?.id) : undefined;
  const selectedRoom = build.selection?.kind === "room" ? office?.rooms.find((room) => room.id === build.selection?.id) : undefined;
  const placing = FURNITURE_CATALOG[build.furnitureType];
  const turn = () => setBuild({ rotation: ((build.rotation + 90) % 360) as FurnitureRotation });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
      const current = useOfficeStore.getState().build;
      if (event.key === "Escape") setBuild({ tool: "select", selection: null, message: null });
      else if (event.key === "r" || event.key === "R") {
        if (current.tool === "place") setBuild({ rotation: ((current.rotation + 90) % 360) as FurnitureRotation });
        else if (current.selection?.kind === "furniture") apply({ type: "rotateFurniture", furnitureId: current.selection.id });
      } else if (event.key === "Delete" && current.selection?.kind === "furniture") {
        apply({ type: "removeFurniture", furnitureId: current.selection.id });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <section className="stack build-panel" data-testid="build-panel">
      <div className="segmented" role="radiogroup" aria-label="Build tool">
        {TOOLS.map(([tool, label]) => (
          <button
            key={tool}
            type="button"
            role="radio"
            aria-checked={build.tool === tool}
            className={build.tool === tool ? "active" : ""}
            onClick={() => setBuild({ tool, message: null })}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="hint">{TOOLS.find(([tool]) => tool === build.tool)?.[2]}</p>
      {build.message && (
        <p className="errors" role="alert" data-testid="build-message">
          {build.message}
        </p>
      )}

      {build.tool === "place" && (
        <div className="stack">
          {FURNITURE_CATEGORIES.map((category) => (
            <div key={category} className="catalog-row">
              <span className="muted">{category}</span>
              <span className="row">
                {Object.values(FURNITURE_CATALOG)
                  .filter((spec) => spec.category === category)
                  .map((spec) => (
                    <button
                      key={spec.type}
                      type="button"
                      disabled={category === "Trophies" && !unlocked.some((type) => type === spec.type)}
                      aria-pressed={build.furnitureType === spec.type}
                      className={build.furnitureType === spec.type ? "selected" : ""}
                      title={`${spec.width} x ${spec.height} tiles${spec.solid ? "" : ", can be walked over"}`}
                      onClick={() => setBuild({ furnitureType: spec.type as FurnitureType, rotation: 0 })}
                    >
                      {spec.label}
                    </button>
                  ))}
              </span>
            </div>
          ))}
          <div className="row">
            <button type="button" disabled={!placing.rotatable} onClick={turn}>
              Rotate (R)
            </button>
            <span className="hint">
              {placing.rotatable ? `${placing.label}, turned ${build.rotation} degrees` : `A ${placing.label.toLowerCase()} cannot be rotated.`}
            </span>
          </div>
        </div>
      )}

      {build.tool === "room" && (
        <label className="inline-field">
          Kind of room
          <select value={build.roomCategory} onChange={(event) => setBuild({ roomCategory: event.target.value as RoomCategory })}>
            {WORK_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {ROOM_NAMES[category]}
              </option>
            ))}
          </select>
        </label>
      )}

      {selectedFurniture && build.tool === "select" && (
        <div className="stack selection" data-testid="build-selection">
          <strong>{FURNITURE_CATALOG[selectedFurniture.type].label}</strong>
          <div className="row">
            <button
              type="button"
              disabled={!FURNITURE_CATALOG[selectedFurniture.type].rotatable}
              onClick={() => apply({ type: "rotateFurniture", furnitureId: selectedFurniture.id })}
            >
              Rotate (R)
            </button>
            <button type="button" onClick={() => apply({ type: "removeFurniture", furnitureId: selectedFurniture.id })}>
              Remove (Del)
            </button>
          </div>
        </div>
      )}

      {selectedRoom && build.tool === "select" && (
        <div className="stack selection" data-testid="build-selection">
          <strong>{selectedRoom.name}</strong>
          <span className="muted">
            {selectedRoom.bounds.width} x {selectedRoom.bounds.height} tiles
            {selectedRoom.locked ? ", locked" : ""}
          </span>
          {selectedRoom.category !== "meeting" && (
            <>
              <label className="inline-field">
                Kind of room
                <select
                  aria-label="Room type"
                  value={selectedRoom.category}
                  onChange={(event) => apply({ type: "setRoomCategory", roomId: selectedRoom.id, category: event.target.value as RoomCategory })}
                >
                  {WORK_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {ROOM_NAMES[category]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="inline-field">
                Move an agent here
                <select
                  aria-label="Assign agent to this room"
                  value=""
                  onChange={(event) => event.target.value && apply({ type: "assignAgentRoom", agentId: event.target.value, roomId: selectedRoom.id })}
                >
                  <option value="">Choose an agent</option>
                  {agents
                    .filter((agent) => !selectedRoom.assignedAgentIds.includes(agent.id))
                    .map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                </select>
              </label>
            </>
          )}
          <div className="row">
            <button type="button" disabled={selectedRoom.assignedAgentIds.length > 0} onClick={() => apply({ type: "removeRoom", roomId: selectedRoom.id })}>
              Remove room
            </button>
            {selectedRoom.assignedAgentIds.length > 0 && <span className="hint">Agents work here.</span>}
          </div>
        </div>
      )}

      <p className="hint">Changes are saved as you make them. Anything you build is kept when the office is regenerated.</p>
    </section>
  );
}
