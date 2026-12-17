import { useEffect, useState } from "react";
import { MAX_FLOORS } from "@agent-office/core";
import { useOfficeStore } from "../store/officeStore";
import "./elevator.css";

const go = async (floor: number) => {
  const state = useOfficeStore.getState();
  if (floor === state.floor || !state.floors.some((item) => item.floorNumber === floor)) return;
  const error = await state.floorAct({ action: "view", floor });
  if (error) useOfficeStore.setState({ notice: error });
};

const addFloor = async () => {
  const error = await useOfficeStore.getState().floorAct({ action: "add" });
  if (error) useOfficeStore.setState({ notice: error });
};

/** The elevator panel on the left of the office: one button per project floor, with a light for floors that need the user. */
export function Elevator() {
  const floor = useOfficeStore((state) => state.floor);
  const floors = useOfficeStore((state) => state.floors);
  const replaying = useOfficeStore((state) => state.replay !== null);
  const current = floors.find((item) => item.floorNumber === floor);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !/^[1-9]$/.test(event.key)) return;
      event.preventDefault();
      void go(Number(event.key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (floors.length === 0) return null;
  return (
    <nav className="elevator" aria-label="Floors" data-testid="elevator">
      <div className="elevator-display" title={current?.rootPath || "No project connected on this floor"}>
        <strong data-testid="floor-display">{floor}F</strong>
        <span>{current?.projectName ?? ""}</span>
      </div>
      {[...floors].sort((a, b) => b.floorNumber - a.floorNumber).map((item) => {
        // The alarm calls the user to a floor they are not looking at.
        const alert = item.hasUrgentAlert && item.floorNumber !== floor;
        return (
          <button
            key={item.floorNumber}
            type="button"
            disabled={replaying}
            aria-current={item.floorNumber === floor}
            className={`${item.floorNumber === floor ? "on" : ""}${alert ? " alert" : ""}`}
            data-floor={item.floorNumber}
            data-alert={alert}
            title={`${item.projectName} · ${item.agentCount} agent${item.agentCount === 1 ? "" : "s"}${alert ? " · needs you" : ""} (Ctrl+${item.floorNumber})`}
            onClick={() => void go(item.floorNumber)}
          >
            {alert && <i className="alarm" aria-label="Needs you" />}
            {item.floorNumber}F
          </button>
        );
      })}
      {floors.length < MAX_FLOORS && (
        <button type="button" disabled={replaying} title="Add a floor for another project" data-testid="add-floor" onClick={() => void addFloor()}>
          +
        </button>
      )}
    </nav>
  );
}

/** Setup section: the floors of the building and the project each one holds. */
export function BuildingSettings() {
  const floor = useOfficeStore((state) => state.floor);
  const floors = useOfficeStore((state) => state.floors);
  const [error, setError] = useState("");
  const act = async (request: Parameters<ReturnType<typeof useOfficeStore.getState>["floorAct"]>[0]) =>
    setError((await useOfficeStore.getState().floorAct(request)) ?? "");
  return (
    <section className="stack" data-testid="building">
      <h2>Building</h2>
      <p className="hint">Each floor is one project with its own rooms, whiteboard, mailbox and server rack. Agents are placed on the floor
        of the project they work in. Removing a floor moves its agents to floor 1.</p>
      <ul className="floor-list">
        {floors.map((item) => (
          <li key={item.floorNumber} className={item.floorNumber === floor ? "current" : ""}>
            <button type="button" onClick={() => void act({ action: "view", floor: item.floorNumber })}>{item.floorNumber}F</button>
            <span>
              <strong>{item.projectName}</strong>
              <small>{item.rootPath || "No project connected"} · {item.agentCount} agent{item.agentCount === 1 ? "" : "s"}</small>
            </span>
            {item.floorNumber > 1 && (
              <button type="button" title={`Remove floor ${item.floorNumber}`} onClick={() => void act({ action: "remove", floor: item.floorNumber })}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {floors.length < MAX_FLOORS && <div className="row"><button type="button" onClick={() => void act({ action: "add" })}>Add floor…</button></div>}
      {error && <p role="alert" className="errors">{error}</p>}
    </section>
  );
}

/** Inspector field: which floor an agent works on, changeable when there is more than one. */
export function FloorSelect({ agentId }: { agentId: string }) {
  const floors = useOfficeStore((state) => state.floors);
  const floor = useOfficeStore((state) => state.agentFloors[agentId] ?? 1);
  if (floors.length < 2) return <>{floor}F</>;
  return (
    <select
      aria-label="Floor"
      value={floor}
      onChange={(event) => {
        void useOfficeStore.getState().floorAct({ action: "moveAgent", agentId, floor: Number(event.target.value) }).then((error) => {
          if (error) useOfficeStore.setState({ notice: error });
        });
      }}
    >
      {floors.map((item) => <option key={item.floorNumber} value={item.floorNumber}>{item.floorNumber}F · {item.projectName}</option>)}
    </select>
  );
}
