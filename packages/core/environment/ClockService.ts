/** The computer's local date and time, as the rest of the application sees it. */
export type OfficeClock = {
  timestamp: number;
  /** ISO date in the local timezone, for example "2026-12-15". */
  localDate: string;
  /** 24-hour local time, for example "14:35". */
  localTime: string;
  /** IANA timezone name, for example "Asia/Seoul". */
  timezone: string;
  hour: number;
  minute: number;
  /** English weekday name. */
  weekday: string;
  isWeekend: boolean;
};

export type ClockOptions = {
  /** Source of the current time; defaults to the system clock. */
  now?: () => number;
  /** Source of the timezone; defaults to the operating system's, read again on every tick. */
  timeZone?: () => string;
};

const systemTimeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The one place that turns "now" into local date and time. Everything that depends on the time
 * of day reads it from here, so the application never disagrees with itself and tests can set
 * the time and the timezone.
 */
export class ClockService {
  private readonly now: () => number;
  private readonly timeZone: () => string;
  private formatter: { zone: string; format: Intl.DateTimeFormat } | null = null;

  constructor(options: ClockOptions = {}) {
    this.now = options.now ?? Date.now;
    this.timeZone = options.timeZone ?? systemTimeZone;
  }

  read(): OfficeClock {
    const timestamp = this.now();
    const timezone = this.timeZone();
    if (this.formatter?.zone !== timezone) {
      this.formatter = {
        zone: timezone,
        format: new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          hourCycle: "h23",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          weekday: "long",
        }),
      };
    }
    const parts = Object.fromEntries(this.formatter.format.formatToParts(timestamp).map((part) => [part.type, part.value]));
    const weekday = parts.weekday ?? "";
    return {
      timestamp,
      localDate: `${parts.year}-${parts.month}-${parts.day}`,
      localTime: `${parts.hour}:${parts.minute}`,
      timezone,
      hour: Number(parts.hour),
      minute: Number(parts.minute),
      weekday,
      isWeekend: weekday === "Saturday" || weekday === "Sunday",
    };
  }

  /**
   * Calls `listener` now and then whenever the displayed minute or the timezone changes.
   * Polling once a second keeps it in step with the operating system, including clock changes.
   */
  watch(listener: (clock: OfficeClock) => void, pollMs = 1000): () => void {
    let shown = "";
    const tick = () => {
      const clock = this.read();
      const key = `${clock.localDate} ${clock.localTime} ${clock.timezone}`;
      if (key === shown) return;
      shown = key;
      listener(clock);
    };
    tick();
    const timer = setInterval(tick, pollMs);
    return () => clearInterval(timer);
  }
}
