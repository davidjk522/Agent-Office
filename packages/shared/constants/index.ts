export const TILE_SIZE = 16;
/** Minimum walkable gap, in tiles, kept between any two rooms. */
export const CORRIDOR_WIDTH = 2;
/** Walkable border, in tiles, kept around the whole office. */
export const OFFICE_MARGIN = 2;

export const MAX_AGENTS = 200;
/** A work room never holds more desks than this; a bigger team gets another room. */
export const MAX_DESKS_PER_ROOM = 8;
/** Single-tile furniture a user can swap freely. */
export const DECOR_TYPES = ["plant", "bookshelf", "server-rack", "cabinet", "water-cooler"] as const;
export const MAX_CONFIG_BYTES = 1_000_000;

export const AGENT_SOURCES = ["claude-code", "copilot", "custom"] as const;

export const AGENT_STATUSES = [
  "idle",
  "working",
  "waiting",
  "error",
  "completed",
  "offline",
  "unknown",
] as const;

export const AGENT_ACTIONS = [
  "sitting",
  "typing",
  "reading",
  "searching",
  "running_command",
  "walking",
  "talking",
  "celebrating",
  "debugging",
  "waiting",
] as const;

export const AGENT_EVENT_TYPES = [
  "session.started",
  "session.ended",
  "task.started",
  "task.completed",
  "task.failed",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "file.read",
  "file.edited",
  "terminal.executed",
  "agent.spawned",
  "agent.stopped",
  "agent.message.sent",
  "agent.message.received",
  "notification.received",
  "agent.waiting",
  "agent.status.changed",
  "turn.completed",
  "task.created",
  "approval.required",
  "approval.resolved",
  "resource.updated",
  "agent.paused",
  "agent.resumed",
  "git.commit",
  "git.merge",
  "git.conflict",
  "git.resolved",
  "handoff",
  "whiteboard.updated",
  "command.requested",
  "file.lock.contended",
  "file.lock.released",
  "review.completed",
  "pipeline.result",
  "env.scan.updated",
  "mail.received",
  "mail.assigned",
  "bug.spawned",
  "bug.collab",
  "bug.resolved",
  "onboarding.completed",
  "onboarding.skipped",
  "telemetry.updated",
  "briefing.ready",
] as const;

export const EVENT_CONFIDENCES = ["observed", "inferred"] as const;

export const CONNECTION_TYPES = ["delegates", "communicates", "reports_to", "collaborates"] as const;

export const SESSION_STATUSES = ["active", "ended", "unknown"] as const;

export const TASK_STATUSES = ["active", "completed", "failed", "unknown"] as const;

/** Port the local event server prefers; it falls back to a free port when this one is taken. */
export const DEFAULT_SERVER_PORT = 47821;
export const MAX_EVENT_BODY_BYTES = 64 * 1024;

/** Order matters: it is the deterministic order rooms are generated and placed in. */
export const ROOM_CATEGORIES = [
  "management",
  "research",
  "development",
  "review",
  "testing",
  "general",
  "meeting",
] as const;

export const DIRECTIONS = ["up", "down", "left", "right"] as const;

export const FURNITURE_TYPES = [
  "desk",
  "chair",
  "table",
  "plant",
  "bookshelf",
  "server-rack",
  "whiteboard",
  "cabinet",
  "water-cooler",
  "sofa",
  "computer",
  "lamp",
  "rug",
  "coffee",
  "conveyor",
  "gold-keyboard",
  "safety-sign",
  "monstera",
] as const;

export const FURNITURE_ROTATIONS = [0, 90, 180, 270] as const;
/** Smallest room a user can create or shrink to, walls included. */
export const MIN_ROOM_SIZE = 5;

/** Character sprite variants. A sprite atlas must provide a sprite for each id. */
export const CHARACTER_IDS = [
  "char-01",
  "char-02",
  "char-03",
  "char-04",
  "char-05",
  "char-06",
  "char-07",
  "char-08",
] as const;

/** Size of a character made from a picture, in its own pixels: twice as fine as the characters drawn in code. */
export const CONCEPT_SPRITE_WIDTH = 32;
export const CONCEPT_SPRITE_HEIGHT = 48;
/** One per `CHARACTER_IDS` entry, so every agent already has a character in every concept. */
export const MAX_CONCEPT_CHARACTERS = CHARACTER_IDS.length;
export const MAX_CONCEPTS = 20;

export const ROOM_NAMES: Record<(typeof ROOM_CATEGORIES)[number], string> = {
  management: "Manager Office",
  research: "Research Room",
  development: "Development Room",
  review: "Review Room",
  testing: "QA Room",
  general: "General Office",
  meeting: "Meeting Room",
};

/**
 * Rule-based role classification. A keyword matches when a word in the text starts with it.
 * Categories are checked in this order, so "Test Manager" is management.
 */
export const ROLE_KEYWORDS: ReadonlyArray<
  readonly [Exclude<(typeof ROOM_CATEGORIES)[number], "meeting" | "general">, readonly string[]]
> = [
  ["management", ["manager", "manage", "orchestrat", "coordinat", "lead", "planner", "supervisor", "관리자", "매니저", "팀장", "기획"]],
  ["research", ["research", "search", "analyst", "연구", "조사", "분석", "리서치"]],
  ["development", ["develop", "coder", "coding", "programmer", "engineer", "개발", "코딩", "프로그래머", "엔지니어"]],
  ["testing", ["tester", "qa", "test", "테스트", "테스터", "품질"]],
  ["review", ["reviewer", "review", "auditor", "리뷰", "검토"]],
];
