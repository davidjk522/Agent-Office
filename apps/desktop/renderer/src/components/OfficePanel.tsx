import { useState } from "react";
import { useOfficeStore } from "../store/officeStore";

export function OfficePanel() {
  const office = useOfficeStore((state) => state.office);
  const agentCount = useOfficeStore((state) => state.agents.length);
  const layoutIssues = useOfficeStore((state) => state.layoutIssues);
  const [errors, setErrors] = useState<string[]>([]);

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
            className="primary"
            onClick={() => {
              void useOfficeStore
                .getState()
                .run({ type: "regenerateOffice" })
                .then((result) => setErrors(result.ok ? [] : result.errors));
            }}
          >
            Regenerate office
          </button>
        </div>
        <p className="hint">
          Adding or removing agents keeps rooms where they are. Regenerating lays everything out again, except rooms
          you have locked.
        </p>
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
                    onChange={(event) =>
                      void useOfficeStore
                        .getState()
                        .run({ type: "setRoomLocked", roomId: room.id, locked: event.target.checked })
                    }
                  />
                  Lock
                </label>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
