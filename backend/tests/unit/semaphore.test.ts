import { describe, expect, it } from "vitest";

import {
  Semaphore,
  SemaphoreQueueFullError,
} from "../../src/shared/concurrency/semaphore.js";

/** A promise that is settled from the outside. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("Semaphore", () => {
  describe("configuration", () => {
    it.each([
      ["zero limit", 0, 0],
      ["negative limit", -1, 0],
      ["fractional limit", 1.5, 0],
      ["negative queue", 1, -1],
      ["fractional queue", 1, 2.5],
      ["NaN limit", Number.NaN, 0],
    ])("rejects %s", (_name, limit, maxQueue) => {
      expect(() => new Semaphore(limit, maxQueue)).toThrow();
    });

    it("accepts a zero-length queue", () => {
      expect(() => new Semaphore(1, 0)).not.toThrow();
    });
  });

  describe("concurrency", () => {
    it("never runs more than the limit at once", async () => {
      const semaphore = new Semaphore(2, 100);
      let running = 0;
      let peak = 0;

      await Promise.all(
        Array.from({ length: 20 }, () =>
          semaphore.run(async () => {
            running++;
            peak = Math.max(peak, running);
            await tick();
            running--;
          }),
        ),
      );

      expect(peak).toBe(2);
      expect(semaphore.stats).toEqual({ active: 0, queued: 0 });
    });

    it("starts waiting tasks in arrival order", async () => {
      const semaphore = new Semaphore(1, 10);
      const gate = deferred();
      const order: number[] = [];

      const first = semaphore.run(() => gate.promise);
      const rest = [1, 2, 3].map((n) =>
        semaphore.run(async () => {
          order.push(n);
        }),
      );

      expect(semaphore.stats).toEqual({ active: 1, queued: 3 });
      gate.resolve();
      await Promise.all([first, ...rest]);

      expect(order).toEqual([1, 2, 3]);
    });

    it("returns each task's own result", async () => {
      const semaphore = new Semaphore(1, 10);

      const results = await Promise.all([
        semaphore.run(async () => "a"),
        semaphore.run(async () => "b"),
        semaphore.run(async () => "c"),
      ]);

      expect(results).toEqual(["a", "b", "c"]);
    });
  });

  describe("failures", () => {
    it("releases the slot when a task throws", async () => {
      const semaphore = new Semaphore(1, 0);

      await expect(
        semaphore.run(async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");

      expect(semaphore.stats.active).toBe(0);
      await expect(semaphore.run(async () => "ok")).resolves.toBe("ok");
    });

    it("lets queued tasks proceed after an earlier one throws", async () => {
      const semaphore = new Semaphore(1, 5);
      const gate = deferred();

      const failing = semaphore.run(async () => {
        await gate.promise;
        throw new Error("boom");
      });
      const next = semaphore.run(async () => "after");

      gate.resolve();

      await expect(failing).rejects.toThrow("boom");
      await expect(next).resolves.toBe("after");
    });

    it("releases the slot when a task rejects asynchronously", async () => {
      const semaphore = new Semaphore(1, 0);
      const gate = deferred();

      const task = semaphore.run(() => gate.promise);
      gate.reject(new Error("late"));
      await expect(task).rejects.toThrow("late");

      expect(semaphore.stats).toEqual({ active: 0, queued: 0 });
    });
  });

  describe("backpressure", () => {
    it("refuses immediately when the queue length is zero", async () => {
      const semaphore = new Semaphore(1, 0);
      const gate = deferred();
      const running = semaphore.run(() => gate.promise);

      await expect(semaphore.run(async () => "x")).rejects.toBeInstanceOf(
        SemaphoreQueueFullError,
      );

      gate.resolve();
      await running;
    });

    it("refuses once the queue is full, and counts only waiting tasks", async () => {
      const semaphore = new Semaphore(1, 2);
      const gate = deferred();

      const running = semaphore.run(() => gate.promise);
      const waiting = [
        semaphore.run(async () => 1),
        semaphore.run(async () => 2),
      ];
      expect(semaphore.stats).toEqual({ active: 1, queued: 2 });

      await expect(semaphore.run(async () => 3)).rejects.toBeInstanceOf(
        SemaphoreQueueFullError,
      );

      gate.resolve();
      await expect(Promise.all([running, ...waiting])).resolves.toBeDefined();
    });

    it("does not run a refused task", async () => {
      const semaphore = new Semaphore(1, 0);
      const gate = deferred();
      const running = semaphore.run(() => gate.promise);
      let ran = false;

      await semaphore
        .run(async () => {
          ran = true;
        })
        .catch(() => undefined);

      expect(ran).toBe(false);
      gate.resolve();
      await running;
    });

    it("accepts new work again once the queue drains", async () => {
      const semaphore = new Semaphore(1, 1);
      const gate = deferred();

      const a = semaphore.run(() => gate.promise);
      const b = semaphore.run(async () => "b");
      await expect(semaphore.run(async () => "c")).rejects.toBeInstanceOf(
        SemaphoreQueueFullError,
      );

      gate.resolve();
      await Promise.all([a, b]);

      await expect(semaphore.run(async () => "d")).resolves.toBe("d");
    });

    it("keeps its counters consistent over a mixed workload", async () => {
      const semaphore = new Semaphore(3, 4);
      let refused = 0;

      await Promise.all(
        Array.from({ length: 40 }, async (_, i) => {
          try {
            await semaphore.run(async () => {
              await tick();
              if (i % 5 === 0) throw new Error("fail");
            });
          } catch (error) {
            if (error instanceof SemaphoreQueueFullError) refused++;
          }
        }),
      );

      expect(refused).toBeGreaterThan(0);
      expect(semaphore.stats).toEqual({ active: 0, queued: 0 });
    });
  });
});
