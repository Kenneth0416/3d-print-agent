import { describe, expect, it } from "vitest";
import { acceptanceFrom, applySpecPatch, defaultSpec, formatAcceptance, renderSpecCard, specChecks, validateSpec } from "../src/spec.js";
import { MockWorkerClient } from "../src/worker/mock.js";
import { BOX_SCRIPT } from "./helpers.js";

describe("spec", () => {
  it("upserts dimensions by id, removes ids, bumps version", () => {
    let s = defaultSpec();
    s = applySpecPatch(s, { purpose: "fan bracket", dimensions: [{ id: "w", label: "宽", target_mm: 40, tol_mm: 0.2, locked: true, measure: { kind: "size", axis: "x" } }] });
    expect(s.version).toBe(2);
    expect(s.dimensions).toHaveLength(1);
    s = applySpecPatch(s, { dimensions: [{ id: "w", target_mm: 42 } as never] });
    expect(s.dimensions[0]).toMatchObject({ target_mm: 42, locked: true, label: "宽" });
    s = applySpecPatch(s, { remove: ["w"] });
    expect(s.dimensions).toHaveLength(0);
    expect(validateSpec(s)).toEqual([]);
  });

  it("rejects bad dimensions", () => {
    const s = defaultSpec();
    s.dimensions.push({ id: "a", label: "a", target_mm: -1, tol_mm: 0, locked: false, measure: { kind: "size", axis: "q" as never } });
    expect(validateSpec(s).length).toBe(2);
  });

  it("turns locked dims into size checks and measures acceptance", async () => {
    const spec = applySpecPatch(defaultSpec(), {
      dimensions: [
        { id: "w", label: "宽", target_mm: 40, tol_mm: 0.2, locked: true, measure: { kind: "size", part: "base", axis: "x" } },
        { id: "h", label: "高", target_mm: 20, tol_mm: 0.5, locked: false, measure: { kind: "size", axis: "z" } },
      ],
    });
    const locked = specChecks(spec, { only: "locked" });
    expect(locked).toEqual([{ id: "dim:w", kind: "size", part: "base", axis: "x", op: "between", min: 39.8, max: 40.2 }]);
    const ev = await new MockWorkerClient().eval({ script: BOX_SCRIPT, checks: specChecks(spec) });
    if (!ev.ok) throw new Error(ev.error);
    const acc = acceptanceFrom(spec, ev, [256, 256, 256]);
    expect(acc.find((a) => a.id === "w")).toMatchObject({ pass: true, measured: 40 });
    expect(acc.find((a) => a.id === "h")).toMatchObject({ pass: false, measured: 12 });
    expect(acc.find((a) => a.id === "watertight")?.pass).toBe(true);
    expect(acc.find((a) => a.id === "build_volume")?.pass).toBe(true);
    expect(formatAcceptance(acc)).toContain("高");
    expect(renderSpecCard(spec, { printer: "p", material: "pla" })).toContain("[LOCKED");

    // checks computed for an older spec are re-judged against the current one
    const newer = applySpecPatch(spec, { dimensions: [{ id: "w", target_mm: 50 } as never] });
    expect(acceptanceFrom(newer, ev).find((a) => a.id === "w")).toMatchObject({ pass: false, measured: 40 });
  });
});
