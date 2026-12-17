import { execFile } from "node:child_process";
import os from "node:os";
import type { Hardware } from "@agent-office/core";

/**
 * How busy this computer is: processor use from the operating system's own counters, and the
 * graphics card through `nvidia-smi` when that program exists. Every value is a measurement;
 * what cannot be measured stays undefined.
 */

export const HARDWARE_INTERVAL_MS = 2000;
/** How often the graphics card is asked while no long run is in progress. */
export const IDLE_GPU_INTERVAL_MS = 30_000;
const GPU_TIMEOUT_MS = 4000;
/** Timers are not exact; a measurement that is due within this is taken now rather than a tick later. */
const SLACK_MS = 250;
export const NVIDIA_SMI = "nvidia-smi";
export const NVIDIA_SMI_ARGS = ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"] as const;

export type CpuTimes = { user: number; nice: number; sys: number; idle: number; irq: number };
/** Runs a program without a shell and resolves with what it printed. Rejects like `execFile` does. */
export type HardwareExec = (file: string, args: readonly string[], options: { timeout: number }) => Promise<string>;
export type HardwareOptions = {
  now?: () => number;
  /** The processor times of every core since the computer started, as `os.cpus()` reports them. */
  cpus?: () => ReadonlyArray<{ times: CpuTimes }>;
  exec?: HardwareExec;
};

const run: HardwareExec = (file, args, { timeout }) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout, windowsHide: true, maxBuffer: 256_000 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
  });

const KEYS = ["cpuPercent", "gpuUtilizationPercent", "gpuVramPercent"] as const;
const whole = (value: number | undefined) => (value === undefined ? undefined : Math.min(100, Math.max(0, Math.round(value))));

/**
 * Reads the `nvidia-smi` query: one line per card, "utilization, memory used, memory total".
 * With several cards the busiest one counts (by utilization, then by memory). A field the
 * driver reports as not available stays undefined.
 */
export function parseNvidiaSmi(output: string): Pick<Hardware, "gpuUtilizationPercent" | "gpuVramPercent"> {
  const number = (field: string | undefined) => (field !== undefined && /^\d+(?:\.\d+)?$/.test(field.trim()) ? Number(field) : undefined);
  type Card = { utilization?: number; vram?: number };
  // Utilization decides; memory use only separates cards that are equally busy.
  const rank = (card: Card | undefined) => (card ? (card.utilization ?? -1) * 1000 + (card.vram ?? -1) : Number.NEGATIVE_INFINITY);
  let best: Card | undefined;
  for (const line of output.split(/\r?\n/, 64)) {
    const [load, used, total] = line.split(",");
    const utilization = number(load);
    const usedMb = number(used);
    const totalMb = number(total);
    const card: Card = {
      ...(utilization !== undefined && utilization <= 100 ? { utilization } : {}),
      ...(usedMb !== undefined && totalMb !== undefined && totalMb > 0 ? { vram: Math.min(100, (usedMb / totalMb) * 100) } : {}),
    };
    if (card.utilization === undefined && card.vram === undefined) continue;
    if (rank(card) > rank(best)) best = card;
  }
  return {
    ...(best?.utilization !== undefined ? { gpuUtilizationPercent: best.utilization } : {}),
    ...(best?.vram !== undefined ? { gpuVramPercent: best.vram } : {}),
  };
}

export class HardwareMonitor {
  private readonly now: () => number;
  private readonly cpus: NonNullable<HardwareOptions["cpus"]>;
  private readonly exec: HardwareExec;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private previous?: { busy: number; total: number };
  /** What was measured last, unrounded. */
  private current: Hardware = {};
  /** The values of the last report, which the next ones are compared with. */
  private reported: Hardware = {};
  /** Whether `nvidia-smi` exists; undefined until it was tried, and never tried again once it was missing. */
  private gpu?: boolean;
  private gpuAt = Number.NEGATIVE_INFINITY;
  private gpuFailing = false;
  private asking = false;

  /**
   * `report` receives all three values (undefined for what is not measured) whenever one of them
   * moved by a percentage point or more. `isBusy` says whether a long run is in progress, which
   * is when the graphics card is worth asking every two seconds.
   */
  constructor(
    private readonly report: (hardware: Hardware) => void,
    private readonly isBusy: () => boolean,
    options: HardwareOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.cpus = options.cpus ?? (() => os.cpus());
    this.exec = options.exec ?? run;
  }

  /** Measures now, then every two seconds. */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), HARDWARE_INTERVAL_MS);
    this.timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.stopped = true;
  }

  /** One measurement. Resolves once the graphics card, if it was due, has answered. */
  async tick(): Promise<void> {
    const cpuPercent = this.measureCpu();
    if (cpuPercent !== undefined) this.current = { ...this.current, cpuPercent };
    this.publish();
    if (!this.gpuDue()) return;
    await this.measureGpu();
    if (!this.stopped) this.publish();
  }

  /** The share of processor time that was not idle since the last measurement; undefined at the first one. */
  private measureCpu(): number | undefined {
    let busy = 0;
    let total = 0;
    try {
      for (const { times } of this.cpus()) {
        const all = times.user + times.nice + times.sys + times.idle + times.irq;
        total += all;
        busy += all - times.idle;
      }
    } catch {
      return undefined;
    }
    const before = this.previous;
    this.previous = { busy, total };
    if (!before || total <= before.total) return undefined;
    return Math.min(100, Math.max(0, ((busy - before.busy) / (total - before.total)) * 100));
  }

  private gpuDue(): boolean {
    if (this.gpu === false || this.asking) return false;
    let busy = false;
    try {
      busy = this.isBusy();
    } catch {
      // Not knowing is treated as nothing running.
    }
    // A card that just failed to answer is not asked again every two seconds.
    const every = busy && !this.gpuFailing ? HARDWARE_INTERVAL_MS : IDLE_GPU_INTERVAL_MS;
    return this.now() - this.gpuAt >= every - SLACK_MS;
  }

  private async measureGpu(): Promise<void> {
    this.asking = true;
    this.gpuAt = this.now();
    let measured: ReturnType<typeof parseNvidiaSmi> = {};
    try {
      measured = parseNvidiaSmi(await this.exec(NVIDIA_SMI, NVIDIA_SMI_ARGS, { timeout: GPU_TIMEOUT_MS }));
      this.gpu = true;
      this.gpuFailing = false;
    } catch (error) {
      // No such program: this computer has no NVIDIA card to ask, now or later.
      if ((error as { code?: unknown }).code === "ENOENT") this.gpu = false;
      else this.gpuFailing = true;
    } finally {
      this.asking = false;
    }
    this.current = { ...this.current, gpuUtilizationPercent: measured.gpuUtilizationPercent, gpuVramPercent: measured.gpuVramPercent };
  }

  private publish(): void {
    const changed = KEYS.some((key) => {
      const before = this.reported[key];
      const after = this.current[key];
      return before === undefined || after === undefined ? before !== after : Math.abs(after - before) >= 1;
    });
    if (!changed) return;
    this.reported = { ...this.current };
    try {
      this.report({
        cpuPercent: whole(this.current.cpuPercent),
        gpuUtilizationPercent: whole(this.current.gpuUtilizationPercent),
        gpuVramPercent: whole(this.current.gpuVramPercent),
      });
    } catch {
      // Whoever listens failing is no reason to stop measuring.
    }
  }
}
