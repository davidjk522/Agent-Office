import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ActionResult, EngineStorage, OfficeEngine } from "@agent-office/core";
import { AgentInputSchema, IdSchema, JobDescriptionSchema, type Agent } from "@agent-office/shared";

const DraftSchema = z.string().trim().min(1).max(6000);
const LinkSchema = z.object({
  file: z.string(),
  body: DraftSchema,
  block: z.string(),
  createdAt: z.number(),
});
export type InstructionLink = z.infer<typeof LinkSchema>;

const ChangeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("saveAgent"),
    input: AgentInputSchema,
    originalId: IdSchema.optional(),
    instructions: z.object({ file: z.string(), body: DraftSchema }).optional(),
  }),
  z.object({ type: z.literal("removeAgent"), agentId: IdSchema, keepFile: z.boolean() }),
]);
export type CharacterChange = z.input<typeof ChangeSchema>;

const JobSchema = z.object({ role: AgentInputSchema.shape.role, description: JobDescriptionSchema.min(1) });
export type Job = z.infer<typeof JobSchema>;

/** Send only the job brief to an installed, local Ollama model. Never send the project file. */
export async function generateInstructions(raw: unknown): Promise<{ model: string; body: string }> {
  const job = JobSchema.parse(raw);
  const port = z.coerce.number().int().positive().max(65535).parse(process.env.AGENT_OFFICE_OLLAMA_PORT ?? 11434);
  const request = async (route: string, data?: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method: data ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
      signal: AbortSignal.timeout(data ? 90_000 : 4000),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Ollama ${route} failed (HTTP ${response.status}).`);
    return response.json();
  };
  const { models } = z.object({
    models: z.array(z.object({ name: z.string(), remote_model: z.string().optional(), remote_host: z.string().optional() })),
  }).parse(await request("tags"));
  const model = models.find((item) =>
    !item.remote_host && !item.remote_model && !/cloud|embed/i.test(item.name) &&
    (!process.env.AGENT_OFFICE_OLLAMA_MODEL || item.name === process.env.AGENT_OFFICE_OLLAMA_MODEL),
  )?.name;
  if (!model) throw new Error("No matching local Ollama model. Install a chat model or use your own text.");
  const answer = await request("chat", {
    model,
    stream: false,
    think: false,
    messages: [
      { role: "system", content: "Turn the supplied role and job description into concise Markdown bullet instructions for that agent only. Use the language of the description. Specify actions, checks and deliverables grounded in the brief. No heading, code fences, file imports, extra permissions or project-wide rules. Return only the bullets." },
      { role: "user", content: JSON.stringify(job) },
    ],
  });
  const { message } = z.object({ message: z.object({ content: DraftSchema }) }).parse(answer);
  return { model, body: message.content };
}

function renderBlock(agent: Agent, body: string): string {
  const heading = `${agent.name} (${agent.role})`.replace(/[\r\n]+/g, " ");
  if (/<!--|(?:^|\s)@/m.test(`${heading}\n${body}`) || body.includes("\0")) {
    throw new Error("Remove HTML comments, file imports (@) and null characters before publishing.");
  }
  return [
    `<!-- agent-office:${agent.id}:start -->`,
    `### ${heading}`,
    `Only when acting as agent \`${agent.id}\`:`,
    "",
    body.replace(/\r\n?/g, "\n"),
    `<!-- agent-office:${agent.id}:end -->`,
  ].join("\n");
}

function documentAt(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.size > 2_000_000)) throw new Error("Expected a regular CLAUDE.md under 2 MB.");
  const text = stat ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file)) : "";
  if (text.includes("\0")) throw new Error("CLAUDE.md must be UTF-8 text.");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return { file, text, stat, newline };
}

const startBoard = "<!-- AGENT_OFFICE_SHARED_CONTEXT_START -->";
const endBoard = "<!-- AGENT_OFFICE_SHARED_CONTEXT_END -->";

export function readInstructions(root: string): string {
  return documentAt(path.join(root, "CLAUDE.md")).text;
}

export function sharedBoard(root: string, change?: { previous: string; body: string }): string {
  const doc = documentAt(path.join(root, "CLAUDE.md"));
  const { text, newline } = doc;
  const a = text.indexOf(startBoard);
  const b = text.indexOf(endBoard);
  if ((a < 0) !== (b < 0) || b < a || a !== text.lastIndexOf(startBoard) || b !== text.lastIndexOf(endBoard)) {
    throw new Error("The shared context markers are damaged or duplicated.");
  }
  const current = a < 0 ? "" : text.slice(a + startBoard.length, b).replaceAll("\r\n", "\n").replace(/^\n|\n$/g, "");
  const before = a < 0 ? text : text.slice(0, a);
  const lastCharacterMarker = before.slice(before.lastIndexOf("<!-- agent-office:"));
  if (/<!-- agent-office:/.test(current) || /^<!-- agent-office:[^\r\n]*?:start -->/.test(lastCharacterMarker)) {
    throw new Error("The shared section overlaps character instructions.");
  }
  if (!change) return current;
  if (current !== change.previous) throw new Error("Shared context changed. Reopen the board before saving.");
  if (/<!-- (?:AGENT_OFFICE_SHARED_CONTEXT_|agent-office:)|\0/.test(change.body)) throw new Error("Reserved instruction markers are not allowed.");
  const block = `${startBoard}${newline}${change.body.replace(/\r\n?/g, "\n").replaceAll("\n", newline)}${newline}${endBoard}`;
  const output = a < 0 ? text + (text && !text.endsWith("\n") ? newline : "") + block + newline :
    text.slice(0, a) + block + text.slice(b + endBoard.length);
  writeDocument(doc, output);
  return change.body;
}

function updateFile(file: string, id: string, previous: string | undefined, next: string | undefined): void {
  const doc = documentAt(file);
  const { stat, text, newline } = doc;
  const start = `<!-- agent-office:${id}:start -->`;
  const end = `<!-- agent-office:${id}:end -->`;
  const first = text.indexOf(start);
  const last = text.indexOf(end);
  const block = next?.replaceAll("\n", newline) ?? "";
  let output: string;
  if (first === -1 && last === -1) {
    if (!next) return;
    if (previous && stat) throw new Error("The linked section was removed outside Agent Office. Unlink it before republishing.");
    output = text + (text && !text.endsWith("\n") ? newline : "") + block + newline;
  } else {
    if (first < 0 || last < first || first !== text.lastIndexOf(start) || last !== text.lastIndexOf(end) ||
        text.slice(first, last + end.length).replaceAll("\r\n", "\n") !== previous) {
      throw new Error("CLAUDE.md has a conflicting or edited agent section. No changes made. Check the file or unlink it.");
    }
    const suffix = text.slice(last + end.length);
    output = text.slice(0, first) + block + (next ? suffix : suffix.replace(/^\r?\n/, ""));
  }
  writeDocument(doc, output);
}

function writeDocument({ stat, text, file }: ReturnType<typeof documentAt>, output: string) {
  if (output === text) return;
  if (Buffer.byteLength(output) > 2_000_000) throw new Error("CLAUDE.md would exceed 2 MB.");
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, output, { flag: "wx", mode: stat?.mode ?? 0o600 });
    const current = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.ino !== current?.ino || stat?.mtimeMs !== current?.mtimeMs || stat?.size !== current?.size) {
      throw new Error("CLAUDE.md changed during save. Please retry.");
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Only explicit desktop edits may publish instructions. Imports, hooks and HTTP cannot choose paths. */
export class CharacterStudio {
  private pickedFile?: string;

  constructor(private engine: OfficeEngine, private storage: EngineStorage) {}

  choose(directory: string): string {
    this.pickedFile = path.join(directory, "CLAUDE.md");
    return this.pickedFile;
  }

  link(raw: unknown): InstructionLink | null {
    const id = IdSchema.parse(raw);
    const agent = this.engine.getState().agents.find((item) => item.id === id);
    const cached = this.storage.loadCache(`instructions:${id}`);
    if (!agent || !cached) return null;
    const link = LinkSchema.parse(cached);
    return link.createdAt === agent.createdAt ? link : null;
  }

  change(raw: unknown): ActionResult {
    const parsed = ChangeSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) };
    const change = parsed.data;
    const id = change.type === "saveAgent" ? change.input.id : change.agentId;
    const previous = this.link(id);
    const draft = change.type === "saveAgent" ? change.instructions : undefined;
    if (draft && draft.file !== (previous?.file ?? this.pickedFile)) {
      return { ok: false, errors: ["Choose a project folder first."] };
    }
    return this.engine.execute(change, (agents) => {
      const agent = agents.find((item) => item.id === id);
      const next = draft && agent
        ? { ...draft, block: renderBlock(agent, draft.body), createdAt: agent.createdAt }
        : null;
      if (!previous && !next) return;
      const key = `instructions:${id}`;
      this.storage.saveCache(key, next);
      try {
        if (next) updateFile(next.file, id, previous?.block, next.block);
        else if (previous && change.type === "removeAgent" && !change.keepFile) {
          updateFile(previous.file, id, previous.block, undefined);
        }
      } catch (error) {
        this.storage.saveCache(key, previous);
        throw error;
      }
      this.pickedFile = undefined;
    });
  }
}
