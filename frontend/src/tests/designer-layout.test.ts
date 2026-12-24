import { describe, it, expect } from "vitest";
import { layerTasks, layoutFlow, plainest } from "@/features/flow/map";
import type { ConduitTask } from "@/types/conduit";

function task(name: string, dependsOn: string[] = []): ConduitTask {
  return {
    name,
    tool: "tool:bash",
    description: name,
    task: `echo ${name}`,
    dependsOn,
  };
}

describe("layerTasks", () => {
  it("puts a linear chain in consecutive rows", () => {
    const depth = layerTasks([task("a"), task("b", ["a"]), task("c", ["b"])]);
    expect([depth.get("a"), depth.get("b"), depth.get("c")]).toEqual([0, 1, 2]);
  });

  it("puts siblings sharing a dependency in the same row", () => {
    const depth = layerTasks([
      task("clone"),
      task("tests", ["clone"]),
      task("review", ["clone"]),
    ]);
    expect(depth.get("tests")).toBe(1);
    expect(depth.get("review")).toBe(1);
  });

  it("uses the longest path when a task has dependencies of differing depth", () => {
    // approve depends on both clone (depth 0) and tests (depth 1), so it must
    // land under tests, not beside it.
    const depth = layerTasks([
      task("clone"),
      task("tests", ["clone"]),
      task("approve", ["clone", "tests"]),
    ]);
    expect(depth.get("approve")).toBe(2);
  });

  it("does not hang on a dependency cycle", () => {
    const depth = layerTasks([task("a", ["b"]), task("b", ["a"])]);
    expect(depth.size).toBe(2);
  });

  it("ignores dependency names that do not exist", () => {
    const depth = layerTasks([task("a", ["ghost"])]);
    expect(depth.get("a")).toBe(0);
  });

  it("ignores a self-dependency", () => {
    const depth = layerTasks([task("a", ["a"])]);
    expect(depth.get("a")).toBe(0);
  });
});

describe("layoutFlow", () => {
  const room = { step: 100, words: 80 };

  it("goes down, parts to both sides and comes together in the middle again", () => {
    const map = layoutFlow([task("clone"), task("tests", ["clone"]), task("review", ["clone"]), task("ship", ["tests", "review"])], room);
    const [clone, tests, review, ship] = ["clone", "tests", "review", "ship"].map((name) => map.at.get(name)!);
    expect([clone.y, tests.y, review.y, ship.y]).toEqual([0, 100, 100, 200]);
    expect(clone.x).toBe(ship.x);
    expect(clone.x).toBe((tests.x + review.x) / 2);
    // Room for the words of the one before.
    expect(Math.abs(tests.x - review.x)).toBeGreaterThanOrEqual(80);
    expect([...map.first]).toEqual(["clone"]);
    expect([...map.last]).toEqual(["ship"]);
    expect([...map.necks].sort()).toEqual(["clone", "ship"]);
  });

  it("goes round the steps that are in between", () => {
    const map = layoutFlow([task("a"), task("b", ["a"]), task("c", ["b"]), task("d", ["a", "c"])], room);
    const long = map.streams.find((s) => s.from === "a" && s.to === "d")!;
    expect(long.via.map((spot) => spot.y)).toEqual([100, 200]);
    for (const [i, name] of ["b", "c"].entries()) expect(long.via[i].x).not.toBe(map.at.get(name)!.x);
  });

  it("draws one step, none, and a circle", () => {
    expect(layoutFlow([task("a")], room)).toMatchObject({ width: 0, height: 0 });
    expect(layoutFlow([], room).at.size).toBe(0);
    expect(layoutFlow([task("a", ["b"]), task("b", ["a"])], room).at.size).toBe(2);
  });

  it("leaves out what another way already says", () => {
    const plain = plainest([task("a"), task("b", ["a"]), task("c", ["a", "b"])]);
    expect(plain[2].dependsOn).toEqual(["b"]);
  });
});
