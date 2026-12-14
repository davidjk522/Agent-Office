/** Remembers recently seen event keys, bounded in size. */
export class Deduplicator {
  private readonly seen = new Map<string, number>();

  constructor(private readonly capacity = 5000) {}

  /**
   * Returns true when `key` was already seen within `windowMs`; otherwise records it.
   * A duplicate does not extend the window, so a steady stream of repeats is still let through
   * once per window.
   */
  isDuplicate(key: string, now: number, windowMs = Number.POSITIVE_INFINITY): boolean {
    const seenAt = this.seen.get(key);
    if (seenAt !== undefined && now - seenAt <= windowMs) return true;

    this.seen.delete(key);
    this.seen.set(key, now);
    if (this.seen.size > this.capacity) {
      const oldest = this.seen.keys().next();
      if (!oldest.done) this.seen.delete(oldest.value);
    }
    return false;
  }
}
