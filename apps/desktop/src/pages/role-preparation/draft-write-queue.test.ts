import { expect, it, vi } from "vitest";
import { DraftWriteQueue } from "./draft-write-queue";

it("drains an edit made during an in-flight save using the returned version", async () => {
  let release: (version: number) => void = () => {};
  const first = new Promise<number>((resolve) => { release = resolve; });
  const write = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(5);
  const queue = new DraftWriteQueue<string>("loaded", 3, write);
  expect(await queue.flush()).toBe(false);
  queue.update("first");
  const autosave = queue.flush();
  queue.update("latest before close");
  const close = queue.flush();
  expect(close).toBe(autosave);
  expect(write.mock.calls).toEqual([["first", 3]]);
  release(4);
  expect(await close).toBe(true);
  expect(write.mock.calls).toEqual([["first", 3], ["latest before close", 4]]);
  expect(await queue.flush()).toBe(false);
});

it("retains dirty data and the previous version after a failed write", async () => {
  const write = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(1);
  const queue = new DraftWriteQueue<string>("", undefined, write);
  queue.update("draft");
  await expect(queue.flush()).rejects.toThrow("unavailable");
  expect(queue.persistedVersion).toBeUndefined();
  expect(await queue.flush()).toBe(true);
  expect(write.mock.calls).toEqual([["draft", undefined], ["draft", undefined]]);
});
