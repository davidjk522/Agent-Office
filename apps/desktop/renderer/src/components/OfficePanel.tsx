import { useState } from "react";
import { DECOR_TYPES, type FurnitureType } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { BuildPanel } from "./BuildPanel";

const DECOR_LABELS: Record<(typeof DECOR_TYPES)[number], string> = {
  plant: "Plant",
  bookshelf: "Bookshelf",
  "server-rack": "Server rack",
  cabinet: "Cabinet",
  "water-cooler": "Water cooler",
};
const isDecor = (type: FurnitureType): type is (typeof DECOR_TYPES)[number] => (DECOR_TYPES as readonly string[]).includes(type);

export function OfficePanel() {
  const office = useOfficeStore((state) => state.office);
  const agentCount = useOfficeStore((state) => state.floorAgents.length);
  const layoutIssues = useOfficeStore((state) => state.layoutIssues);
  const building = useOfficeStore((state) => state.build.active);
  const [confirmReset, setConfirmReset] = useState(false);
  const replaying = useOfficeStore((state) => state.replay !== null);
  const [errors, setErrors] = useState<string[]>([]);
  const { run } = useOfficeStore.getState();

  if (!office || agentCount === 0) return <p className="hint">Import a team to generate an office.</p>;

  return (
    <div className="stack">
      <section className="stack">
        <h2>{office.name}</h2>
        <p className="muted" data-testid="office-summary">
          {office.width} × {office.height} tiles · layout v{office.layoutVersion}
        </p>
        <div className="row">
          <button
            type="button"
            className={building ? "primary" : ""}
            aria-pressed={building}
            disabled={replaying}
            onClick={() => useOfficeStore.getState().setBuild({ active: !building, tool: "select", selection: null, message: null })}
          >
            {building ? "Done building" : "Build mode"}
          </button>
          <button type="button" onClick={() => void run({ type: "regenerateOffice" }).then((result) => setErrors(result.ok ? [] : result.errors))}>
            Regenerate office
          </button>
        </div>
        <p className="hint">
          Adding or removing agents keeps rooms where they are. Regenerating lays everything out again, except rooms you
          have locked or built in.
        </p>
        {building && <BuildPanel />}
        <div className="row">
          <button
            type="button"
            onClick={() => {
              if (!confirmReset) return setConfirmReset(true);
              setConfirmReset(false);
              void run({ type: "resetLayout" }).then((result) => setErrors(result.ok ? [] : result.errors));
            }}
          >
            {confirmReset ? "Click again to discard everything you built" : "Reset to automatic layout"}
          </button>
          {confirmReset && (
            <button type="button" onClick={() => setConfirmReset(false)}>
              Keep it
            </button>
          )}
        </div>
      </section>

      {(errors.length > 0 || layoutIssues.length > 0) && (
        <ul className="errors" role="alert">
          {[...errors, ...layoutIssues.map((issue) => issue.message)].map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}

      <section className="stack">
        <h2>Rooms</h2>
        <ul className="room-list" data-testid="room-list">
          {office.rooms.map((room) => {
            const desks = office.desks.filter((desk) => desk.roomId === room.id).length;
            const decor = office.furniture.filter((item) => item.roomId === room.id && isDecor(item.type));
            return (
              <li key={room.id} data-room-id={room.id}>
                <div>
                  <strong>{room.name}</strong>
                  <span className="muted">
                    {room.category === "meeting"
                      ? `${office.furniture.filter((item) => item.roomId === room.id && item.type === "chair").length} seats`
                      : `${room.assignedAgentIds.length} of ${desks} desks in use`}
                  </span>
                </div>
                <label className="check" title="A locked room keeps its position when the office is regenerated">
                  <input
                    type="checkbox"
                    checked={room.locked}
                    onChange={(event) => void run({ type: "setRoomLocked", roomId: room.id, locked: event.target.checked })}
                  />
                  Lock
                </label>
                {decor.length > 0 && (
                  <details>
                    <summary>Furniture</summary>
                    <div className="row">
                      {decor.map((item, index) => (
                        <select
                          key={item.id}
                          aria-label={`${room.name} decoration ${index + 1}`}
                          value={item.type}
                          onChange={(event) =>
                            void run({ type: "setFurnitureType", furnitureId: item.id, furnitureType: event.target.value as FurnitureType })
                          }
                        >
                          {DECOR_TYPES.map((type) => (
                            <option key={type} value={type}>
                              {DECOR_LABELS[type]}
                            </option>
                          ))}
                        </select>
                      ))}
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
