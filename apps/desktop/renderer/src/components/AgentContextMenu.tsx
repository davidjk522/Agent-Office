import { useEffect, useRef } from "react";
import { simulation } from "../game/simulation";
import { useOfficeStore } from "../store/officeStore";
import { NO_CAPABILITIES } from "./AgentCommands";

type Item = { label: string; run?: () => void; disabledReason?: string; note?: string };

/** The right-click menu of a character: what can be done with this agent, and why some things cannot. */
export function AgentContextMenu() {
  const menu = useOfficeStore((state) => state.contextMenu);
  const agent = useOfficeStore((state) => state.agents.find((candidate) => candidate.id === menu?.agentId));
  const capabilities = useOfficeStore((state) => (menu ? state.control.capabilities[menu.agentId] : undefined)) ?? NO_CAPABILITIES;
  const office = useOfficeStore((state) => state.office);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => useOfficeStore.setState({ contextMenu: null });

  useEffect(() => {
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  if (!menu || !agent) return null;
  const store = useOfficeStore.getState();
  const selected = store.selectedAgentIds.includes(agent.id) ? store.selectedAgentIds : [agent.id];
  const meeting = office?.rooms.find((room) => room.category === "meeting");
  const unsupported = (able: boolean) => (able ? {} : { disabledReason: capabilities.reason ?? "Not supported by this agent's integration." });

  const items: Item[] = [
    { label: "View details", run: () => store.openTab("inspector") },
    { label: "Edit character", run: () => useOfficeStore.setState({ editor: { mode: "edit", agent } }) },
    { label: "Assign task…", run: () => store.openTab("inspector"), ...unsupported(capabilities.canAssignTask) },
    { label: "Change task priority…", run: () => store.openTab("inspector"), ...unsupported(capabilities.canAssignTask) },
    { label: "Pause agent", run: () => void store.sendControl({ action: "pause", agentId: agent.id }), ...unsupported(capabilities.canPause) },
    { label: "Resume agent", run: () => void store.sendControl({ action: "resume", agentId: agent.id }), ...unsupported(capabilities.canResume) },
    {
      label: "Send to meeting room",
      run: () => void store.sendControl({ action: "sendToMeeting", agentIds: selected }),
      ...unsupported(capabilities.canJoinMeeting),
    },
    {
      label: "Walk character to the meeting room",
      note: "Moves the character only",
      ...(meeting
        ? { run: () => void simulation.commandMove(selected, { x: meeting.door.x, y: meeting.door.y - 1 }) }
        : { disabledReason: "This office has no meeting room." }),
    },
    { label: "Send character back to its desk", note: "Moves the character only", run: () => simulation.returnHome(selected) },
    { label: "View activity history", run: () => store.openTab("feed", agent.id) },
    { label: "Remove character", run: () => useOfficeStore.setState({ editor: { mode: "remove", agent } }) },
  ];

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label={`Actions for ${agent.name}`}
      data-testid="agent-menu"
      style={{ left: Math.min(menu.x, window.innerWidth - 300), top: Math.max(0, Math.min(menu.y, window.innerHeight - 480)) }}
    >
      <strong>{selected.length > 1 ? `${agent.name} and ${selected.length - 1} more` : agent.name}</strong>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          disabled={item.disabledReason !== undefined}
          title={item.disabledReason ?? ""}
          onClick={() => {
            close();
            item.run?.();
          }}
        >
          <span>{item.label}</span>
          {(item.disabledReason !== undefined || item.note) && <small>{item.disabledReason !== undefined ? "Not available" : item.note}</small>}
        </button>
      ))}
      <p className="hint">
        Right-click the floor to walk the selected characters there. Moving a character never changes what its agent is
        doing.
      </p>
    </div>
  );
}
