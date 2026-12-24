import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PeriodicJob } from "../../src/shared/jobs/periodic-job.js";

const INTERVAL = 100;

function fakeLogger() {
  const logger = { info: vi.fn(), error: vi.fn() };
  return { logger, asLogger: logger as unknown as Logger };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("PeriodicJob", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not run before the first interval, then runs repeatedly", async () => {
    const task = vi.fn().mockResolvedValue(undefined);
    const job = new PeriodicJob("t", INTERVAL, task, fakeLogger().asLogger);
    job.start();

    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(task).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(task).toHaveBeenCalledTimes(4);

    await job.stop();
  });

  it("never runs two executions at the same time", async () => {
    let running = 0;
    let maxRunning = 0;
    let completed = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await sleep(INTERVAL * 2.5); // slower than the interval
      running--;
      completed++;
    };
    const job = new PeriodicJob("t", INTERVAL, task, fakeLogger().asLogger);
    job.start();

    await vi.advanceTimersByTimeAsync(INTERVAL * 20);

    // A run may still be in progress; let fake time pass so stop() can finish.
    const stopping = job.stop();
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    await stopping;

    expect(maxRunning).toBe(1);
    expect(completed).toBeGreaterThanOrEqual(3);
  });

  it("logs a failure and keeps the schedule alive", async () => {
    const { logger, asLogger } = fakeLogger();
    const task = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);
    const job = new PeriodicJob("flaky", INTERVAL, task, asLogger);
    job.start();

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);

    expect(task.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ job: "flaky", err: expect.any(Error) }),
      expect.any(String),
    );
    await job.stop();
  });

  it("stop() prevents further runs", async () => {
    const task = vi.fn().mockResolvedValue(undefined);
    const job = new PeriodicJob("t", INTERVAL, task, fakeLogger().asLogger);
    job.start();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(task).toHaveBeenCalledTimes(1);

    await job.stop();
    await vi.advanceTimersByTimeAsync(INTERVAL * 10);

    expect(task).toHaveBeenCalledTimes(1);
  });

  it("stop() waits for a run that is in progress", async () => {
    let finished = false;
    const task = async () => {
      await sleep(500);
      finished = true;
    };
    const job = new PeriodicJob("t", INTERVAL, task, fakeLogger().asLogger);
    job.start();
    await vi.advanceTimersByTimeAsync(INTERVAL); // task is now running

    let stopped = false;
    const stopping = job.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(stopped).toBe(false);
    expect(finished).toBe(false);

    await vi.advanceTimersByTimeAsync(100);
    await stopping;
    expect(finished).toBe(true);
    expect(stopped).toBe(true);
  });

  it("stop() before the first run is immediate and safe to repeat", async () => {
    const task = vi.fn().mockResolvedValue(undefined);
    const job = new PeriodicJob("t", INTERVAL, task, fakeLogger().asLogger);
    job.start();

    await job.stop();
    await job.stop();
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);

    expect(task).not.toHaveBeenCalled();
  });

  it("stop() without start() is safe", async () => {
    const job = new PeriodicJob("t", INTERVAL, vi.fn(), fakeLogger().asLogger);
    await expect(job.stop()).resolves.toBeUndefined();
  });

  it.each([0, -1])("is disabled for interval %s", async (interval) => {
    const { logger, asLogger } = fakeLogger();
    const task = vi.fn().mockResolvedValue(undefined);
    const job = new PeriodicJob("off", interval, task, asLogger);

    job.start();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(task).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { job: "off" },
      "Scheduled job disabled",
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
