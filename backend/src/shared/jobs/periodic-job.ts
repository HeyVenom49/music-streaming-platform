import type { Logger } from "pino";

/**
 * Runs an async task repeatedly. The next run is scheduled only after the
 * previous one finishes, so runs never overlap. Failures are logged and do
 * not stop the schedule. The timer does not keep the process alive.
 */
export class PeriodicJob {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly task: () => Promise<unknown>,
    private readonly logger: Logger,
  ) {}

  public start(): void {
    if (this.intervalMs <= 0) {
      this.logger.info({ job: this.name }, "Scheduled job disabled");
      return;
    }
    this.stopped = false;
    this.schedule();
    this.logger.info(
      { job: this.name, intervalMs: this.intervalMs },
      "Scheduled job started",
    );
  }

  /** Cancels future runs and waits for a run in progress to finish. */
  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.current;
  }

  private schedule(): void {
    this.timer = setTimeout(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    this.timer = null;
    this.current = this.execute();
    await this.current;
    this.current = null;
    if (!this.stopped) this.schedule();
  }

  private async execute(): Promise<void> {
    try {
      await this.task();
    } catch (error) {
      this.logger.error({ err: error, job: this.name }, "Scheduled job failed");
    }
  }
}
