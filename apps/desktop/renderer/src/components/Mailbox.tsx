import { useEffect, useRef, useState } from "react";
import type { MailboxItem, MailboxRequest } from "../../../electron/mailbox";
import { MAIL_DRAG_TYPE } from "../game/mailDrop";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

const SOURCE_TEXT: Record<MailboxItem["source"], string> = { GITHUB_ISSUE: "Issue", GITHUB_PR_REVIEW: "Review request" };
const BRIEF_LENGTH = 8000;

const closeDrawer = () => useOfficeStore.setState({ mailOpen: false });
const closeAssign = () => useOfficeStore.setState({ mailAssign: null });

function age(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days < 60 ? `${days} d ago` : `${Math.floor(days / 30)} mo ago`;
}

/** The mailbox button in the header, with the drawer it opens and the dialog that gives mail to an agent. */
export function MailHud() {
  const known = useOfficeStore((state) => state.mailbox !== null);
  const unread = useOfficeStore((state) => state.mailbox?.items.filter((item) => !item.isRead).length ?? 0);
  const message = useOfficeStore((state) => state.mailbox?.status.message);
  const open = useOfficeStore((state) => state.mailOpen);
  const assigning = useOfficeStore((state) => state.mailAssign);
  if (!known) return null;
  return (
    <>
      <button
        type="button"
        className={unread > 0 ? "badge" : undefined}
        data-testid="mail-button"
        aria-expanded={open}
        aria-controls="mail-drawer"
        title={message}
        onClick={() => useOfficeStore.setState({ mailOpen: !open })}
      >
        Mail ({unread})
      </button>
      {open && <MailDrawer />}
      {assigning && <AssignDialog key={`${assigning.mailId}:${assigning.agentId}`} mailId={assigning.mailId} agentId={assigning.agentId} />}
    </>
  );
}

/** The mail as `gh` last listed it. It stays beside the office so that a card can be dragged onto a character. */
function MailDrawer() {
  const mailbox = useOfficeStore((state) => state.mailbox);
  // Mail belongs to this floor's project, and so do the agents it can be handed to.
  const agents = useOfficeStore((state) => state.floorAgents);
  const capabilities = useOfficeStore((state) => state.control.capabilities);
  const replaying = useOfficeStore((state) => state.replay !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const { mailboxAct } = useOfficeStore.getState();

  useEffect(() => {
    // The connected project may have changed since the mailbox was last looked at.
    void mailboxAct({ action: "status" });
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (!mailbox) return null;
  const { status, items } = mailbox;
  const act = async (request: MailboxRequest) => {
    setBusy(true);
    const reply = await mailboxAct(request);
    setBusy(false);
    setError(typeof reply === "string" ? reply : "");
  };
  const nameOf = (agentId: string) => agents.find((agent) => agent.id === agentId)?.name ?? agentId;
  const how = replaying
    ? "Return to live to assign mail."
    : agents.length === 0
      ? "Create a character to give mail to."
      : "Drag a card onto a character in the office, or choose one under “Assign to…”.";

  return (
    <section
      id="mail-drawer"
      className="mail-drawer stack"
      role="dialog"
      aria-label="Mailbox"
      data-testid="mail-drawer"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") closeDrawer();
      }}
    >
      <div className="row spread">
        <h2>Mailbox</h2>
        <span className="row">
          <button type="button" disabled={busy || status.state === "off"} onClick={() => void act({ action: "refresh" })}>
            {busy ? "Reading…" : "Refresh"}
          </button>
          <button type="button" disabled={busy || items.every((item) => item.isRead)} onClick={() => void act({ action: "read" })}>
            Mark all read
          </button>
          <button type="button" onClick={closeDrawer}>
            Close
          </button>
        </span>
      </div>
      <p className="hint" role="status" data-testid="mail-status">
        {status.message}
        {status.checkedAt !== undefined && ` Checked at ${formatTime(status.checkedAt)}.`}
      </p>
      {error && (
        <p className="errors" role="alert">
          {error}
        </p>
      )}
      {items.length > 0 && <p className="hint">{how}</p>}
      <ul className="mail-list" data-testid="mail-list">
        {items.map((item) => (
          <li
            key={item.mailId}
            className={item.isRead ? "mail-card" : "mail-card unread"}
            draggable={!replaying}
            onDragStart={(event) => {
              event.dataTransfer.setData(MAIL_DRAG_TYPE, item.mailId);
              event.dataTransfer.effectAllowed = "copy";
            }}
          >
            <span className="row">
              <span className="chip">
                {SOURCE_TEXT[item.source]} #{item.externalId}
              </span>
              <time className="muted" dateTime={new Date(item.receivedAt).toISOString()} title={`Last changed on GitHub: ${new Date(item.receivedAt).toLocaleString()}`}>
                {age(item.receivedAt, now)}
              </time>
              {!item.isRead && <span className="tag">Unread</span>}
            </span>
            <strong>{item.title}</strong>
            {item.labels.length > 0 && (
              <span className="chips">
                {item.labels.map((label, index) => (
                  <span key={`${index}:${label}`} className="chip">
                    {label}
                  </span>
                ))}
              </span>
            )}
            {item.bodySummary && <span className="mail-text muted">{item.bodySummary}</span>}
            {item.assignedTo && (
              <span className="hint" data-testid="mail-assigned" title="Assigned means the brief was handed over. What the agent did with it shows in its own tasks and activity.">
                Assigned to {nameOf(item.assignedTo)}
              </span>
            )}
            <span className="row">
              {item.url?.startsWith("https://") && (
                <button type="button" onClick={() => window.open(item.url, "_blank", "noopener")}>
                  Open on GitHub
                </button>
              )}
              {!item.isRead && (
                <button type="button" disabled={busy} onClick={() => void act({ action: "read", mailId: item.mailId })}>
                  Mark as read
                </button>
              )}
              <select
                aria-label={`Assign “${item.title}” to an agent`}
                value=""
                disabled={replaying || agents.length === 0}
                onChange={(event) => {
                  if (event.target.value) useOfficeStore.setState({ mailAssign: { mailId: item.mailId, agentId: event.target.value } });
                }}
              >
                <option value="">Assign to…</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} · {capabilities[agent.id]?.canAssignTask ? "as a task" : "on the whiteboard"}
                  </option>
                ))}
              </select>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The brief for one item and one agent. Nothing is delivered until the user has seen it and sends it. */
function AssignDialog({ mailId, agentId }: { mailId: string; agentId: string }) {
  const item = useOfficeStore((state) => state.mailbox?.items.find((candidate) => candidate.mailId === mailId));
  const agent = useOfficeStore((state) => state.agents.find((candidate) => candidate.id === agentId));
  const capability = useOfficeStore((state) => state.control.capabilities[agentId]);
  const project = useOfficeStore((state) => state.mailbox?.status.project ?? "");
  const replaying = useOfficeStore((state) => state.replay !== null);
  const ref = useRef<HTMLDialogElement>(null);
  const [brief, setBrief] = useState("");
  const [origin, setOrigin] = useState("");
  const [busy, setBusy] = useState<"" | "load" | "ai" | "send">("load");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const { mailboxAct } = useOfficeStore.getState();

  const draft = async (ai: boolean) => {
    setBusy(ai ? "ai" : "load");
    setError("");
    setNote("");
    const reply = await mailboxAct({ action: "draft", mailId, ai });
    setBusy("");
    if (typeof reply === "string") return setError(reply);
    if (!reply.draft) return;
    if (!ai) {
      setBrief(reply.draft.brief);
      setOrigin("Standard brief · what GitHub returned for this item");
    } else if (reply.draft.model) {
      setBrief(reply.draft.brief);
      setOrigin(`AI draft · ${reply.draft.model} · compare it with the item before sending`);
    } else {
      // No local model: what is in the box stays as it is.
      setNote(reply.draft.note ?? "Local AI is not available, so the brief was left as it is.");
    }
  };
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    void draft(false);
  }, []);

  const via = capability?.canAssignTask ? "task" : "whiteboard";
  const nowhere = via === "whiteboard" && !project;
  const send = async () => {
    setBusy("send");
    setError("");
    setNote("");
    const reply = await mailboxAct({ action: "assign", mailId, agentId, brief, via });
    setBusy("");
    if (typeof reply === "string") return setError(reply);
    if (reply.outcome?.ok) setSent(reply.outcome.message);
    else setError(reply.outcome?.message ?? "The brief could not be delivered.");
  };

  return (
    <dialog className="studio interaction" ref={ref} data-testid="mail-assign" onCancel={closeAssign} onClose={closeAssign} onKeyDown={(event) => event.stopPropagation()}>
      <div className="stack">
        {!item || !agent ? (
          <p role="status">{sent || (item ? "That agent no longer exists." : "That mail is no longer in the mailbox.")}</p>
        ) : (
          <>
            <h2>Assign to {agent.name}</h2>
            <p>
              <span className="chip">
                {SOURCE_TEXT[item.source]} #{item.externalId}
              </span>{" "}
              {item.title}
            </p>
            {sent ? (
              <p role="status" data-testid="mail-outcome">
                {sent}
              </p>
            ) : (
              <>
                <p className="hint" data-testid="mail-delivery">
                  {via === "task"
                    ? `${agent.name} takes tasks from Agent Office, so this brief is sent as a task. It counts as sent, not as done, until ${agent.name} reports back; the Agent tab shows the task.`
                    : nowhere
                      ? `${agent.name} cannot take tasks from Agent Office, and no project is connected, so there is nowhere to leave the brief. Connect a project in Setup, or choose an agent that accepts tasks.`
                      : `${agent.name} cannot take tasks from Agent Office. The brief is added to the shared whiteboard instead (${project} · CLAUDE.md). Nothing is sent to ${agent.name} directly: this only helps agents that read that project's CLAUDE.md.`}
                  {via === "whiteboard" && capability?.reason ? ` ${capability.reason}` : ""}
                </p>
                <span className="hint">{origin || "Preparing the brief…"}</span>
                <textarea
                  aria-label="Brief for the agent"
                  rows={12}
                  maxLength={BRIEF_LENGTH}
                  disabled={busy !== ""}
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                />
                <div className="row">
                  <button type="button" disabled={busy !== ""} title="Sends only this item's title, labels and text to Ollama on this computer." onClick={() => void draft(true)}>
                    {busy === "ai" ? "Writing with local AI…" : "Draft with local AI"}
                  </button>
                  <button type="button" disabled={busy !== ""} onClick={() => void draft(false)}>
                    Standard brief
                  </button>
                  <button type="button" className="primary" disabled={busy !== "" || !brief.trim() || nowhere || replaying} onClick={() => void send()}>
                    {via === "task" ? "Send as a task" : "Send to the whiteboard"}
                  </button>
                </div>
                {replaying && <p className="hint">Return to live to assign mail.</p>}
                {note && (
                  <p className="hint" role="status">
                    {note}
                  </p>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <p className="errors" role="alert">
            {error}
          </p>
        )}
        <button type="button" onClick={closeAssign}>
          {sent ? "Close" : "Cancel"}
        </button>
      </div>
    </dialog>
  );
}
