import { useState, type FormEvent } from "react";
import { TASK_PRIORITIES, type AgentCapabilities, type AgentCommand, type TaskPriority, type UserTask } from "@agent-office/shared";
import { useOfficeStore } from "../store/officeStore";
import { formatTime } from "./FeedPanel";

const COMMAND_LABELS: Record<AgentCommand["kind"], string> = {
  assignTask: "Assign task",
  pause: "Pause",
  resume: "Resume",
  joinMeeting: "Send to meeting",
  compact: "Compact context",
  resolveApproval: "Approval decision",
};
/** What each command status means for the user. A sent command is not a finished one. */
const STATUS_TEXT: Record<AgentCommand["status"], string> = {
  requested: "Sent, waiting for the agent to answer",
  accepted: "Accepted by the agent",
  running: "The agent is working on it",
  completed: "Completed, as reported by the agent",
  failed: "Failed",
  unsupported: "Not supported, nothing was sent",
};
const TASK_STATUS_TEXT: Record<UserTask["status"], string> = {
  pending: "waiting for pickup",
  assigned: "accepted",
  running: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

export const NO_CAPABILITIES: AgentCapabilities = {
  canAssignTask: false,
  canPause: false,
  canResume: false,
  canDelegate: false,
  canJoinMeeting: false,
  reason: "Agent Office is still finding out what this agent supports.",
};

/** Commands the user can give the selected agent, and what became of earlier ones. */
export function AgentCommands({ agentId }: { agentId: string }) {
  const capabilities = useOfficeStore((state) => state.control.capabilities[agentId]) ?? NO_CAPABILITIES;
  const allTasks = useOfficeStore((state) => state.control.tasks);
  const allCommands = useOfficeStore((state) => state.control.commands);
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const { sendControl } = useOfficeStore.getState();

  const tasks = allTasks.filter((task) => task.agentId === agentId).slice(-6).reverse();
  const commands = allCommands.filter((command) => command.agentId === agentId).slice(-5).reverse();
  const anySupported = capabilities.canAssignTask || capabilities.canPause || capabilities.canResume || capabilities.canJoinMeeting ||
    capabilities.canCompact || capabilities.canResolveApproval;

  const send = async (request: Parameters<typeof sendControl>[0]) => {
    setSending(true);
    const result = await sendControl(request);
    setSending(false);
    setError(result.status === "failed" || result.status === "unsupported" ? (result.message ?? "The command could not be sent.") : null);
    return result;
  };
  const assign = async (event: FormEvent) => {
    event.preventDefault();
    const result = await send({ action: "assignTask", agentId, description, priority });
    if (result.status === "requested") setDescription("");
  };

  return (
    <section className="stack" data-testid="agent-commands">
      <h2>Commands</h2>
      {!anySupported && (
        <p className="hint" data-testid="commands-unsupported">
          {capabilities.reason}
        </p>
      )}

      <form className="stack" onSubmit={(event) => void assign(event)}>
        <textarea
          rows={2}
          aria-label="Task description"
          placeholder="Describe a task for this agent"
          value={description}
          disabled={!capabilities.canAssignTask}
          onChange={(event) => setDescription(event.target.value)}
        />
        <div className="row">
          <select aria-label="Task priority" value={priority} disabled={!capabilities.canAssignTask} onChange={(event) => setPriority(event.target.value as TaskPriority)}>
            {TASK_PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="primary"
            disabled={!capabilities.canAssignTask || sending || description.trim() === ""}
            title={capabilities.canAssignTask ? "" : capabilities.reason}
          >
            Assign task
          </button>
        </div>
      </form>

      <div className="row">
        <button type="button" disabled={!capabilities.canPause || sending} title={capabilities.canPause ? "" : capabilities.reason} onClick={() => void send({ action: "pause", agentId })}>
          Pause agent
        </button>
        <button type="button" disabled={!capabilities.canResume || sending} title={capabilities.canResume ? "" : capabilities.reason} onClick={() => void send({ action: "resume", agentId })}>
          Resume agent
        </button>
        <button
          type="button"
          disabled={!capabilities.canJoinMeeting || sending}
          title={capabilities.canJoinMeeting ? "" : capabilities.reason}
          onClick={() => void send({ action: "sendToMeeting", agentIds: [agentId] })}
        >
          Send to meeting
        </button>
      </div>
      {error && (
        <p className="errors" role="alert">
          {error}
        </p>
      )}

      {tasks.length > 0 && (
        <ul className="plain-list" data-testid="user-tasks">
          {tasks.map((task) => (
            <li key={task.id} className={`user-task task-${task.status}`}>
              <span>{task.description}</span>
              <span className="row">
                <span className="chip" data-testid="task-status">
                  {TASK_STATUS_TEXT[task.status]}
                </span>
                {task.status === "pending" ? (
                  <>
                    <select
                      aria-label="Change task priority"
                      value={task.priority}
                      onChange={(event) => void send({ action: "setPriority", taskId: task.id, priority: event.target.value as TaskPriority })}
                    >
                      {TASK_PRIORITIES.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => void send({ action: "cancelTask", taskId: task.id })}>
                      Withdraw
                    </button>
                  </>
                ) : (
                  <span className="muted">{task.priority} priority</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {commands.length > 0 && (
        <ul className="plain-list" data-testid="command-log">
          {commands.map((command) => (
            <li key={command.id} className={`command command-${command.status}`}>
              <time className="muted">{formatTime(command.updatedAt)}</time> {COMMAND_LABELS[command.kind]}:{" "}
              <span data-testid="command-status">
                {STATUS_TEXT[command.status]}
                {command.status === "requested" && <span className="pending-dots" aria-hidden="true" />}
              </span>
              {command.message && command.status !== "unsupported" && <span className="muted"> ({command.message})</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
