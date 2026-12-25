/** Thrown when the waiting line is full. Callers decide how to report it. */
export class SemaphoreQueueFullError extends Error {
  constructor() {
    super("Semaphore queue is full");
    this.name = "SemaphoreQueueFullError";
  }
}

/**
 * Limits how many async tasks run at once. Extra tasks wait in a FIFO line;
 * once the line is `maxQueue` long, new tasks are refused immediately, so
 * overload turns into fast errors instead of unbounded memory and latency.
 */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly limit: number,
    private readonly maxQueue: number,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error("Semaphore limit must be an integer >= 1");
    }
    if (!Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new Error("Semaphore maxQueue must be an integer >= 0");
    }
  }

  /** Runs `task` when a slot is free; the slot is always released. */
  public async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  public get stats(): { active: number; queued: number } {
    return { active: this.active, queued: this.waiters.length };
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new SemaphoreQueueFullError());
    }
    // The slot is handed over by release(), so `active` stays unchanged.
    return new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.active--;
    }
  }
}
