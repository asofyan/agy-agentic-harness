import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { evaluateHook, loadAgentModels } from "./enforce-subagent-model.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");

describe("loadAgentModels", () => {
  it("reads explicit non-inherit tiers for all 8 bundled agents", () => {
    const models = loadAgentModels(PLUGIN_ROOT);
    assert.deepEqual(models, {
      explorer: "flash",
      librarian: "flash",
      fixer: "flash",
      observer: "flash",
      designer: "pro",
      oracle: "pro",
      council: "pro",
      promoter: "pro",
    });
  });
});

describe("evaluateHook", () => {
  it("rewrites omitted Model on harness subagents to their canonical tier", () => {
    const res = evaluateHook(
      {
        toolCall: {
          name: "invoke_subagent",
          args: { TypeName: "explorer", Role: "Codebase Mapper", Prompt: "Map files" },
        },
      },
      PLUGIN_ROOT,
    );
    assert.equal(res.decision, "allow");
    assert.deepEqual(res.overwrite, { Model: "flash" });
  });

  it("rewrites explicit Model='inherit' on harness subagents (including designer)", () => {
    for (const [typeName, expected] of [
      ["explorer", "flash"],
      ["fixer", "flash"],
      ["librarian", "flash"],
      ["observer", "flash"],
      ["designer", "pro"],
      ["oracle", "pro"],
      ["council", "pro"],
      ["promoter", "pro"],
    ]) {
      const res = evaluateHook(
        {
          toolCall: {
            name: "invoke_subagent",
            args: { TypeName: typeName, Model: "inherit", Role: "Worker", Prompt: "Do work" },
          },
        },
        PLUGIN_ROOT,
      );
      assert.equal(res.decision, "allow");
      assert.deepEqual(res.overwrite, { Model: expected }, `Mismatch for ${typeName}`);
    }
  });

  it("keeps explicit non-inherit tier (e.g. flash_lite or council mixed flash/pro)", () => {
    const res = evaluateHook(
      {
        toolCall: {
          name: "invoke_subagent",
          args: { TypeName: "explorer", Model: "flash_lite", Role: "Fast grep", Prompt: "Find foo" },
        },
      },
      PLUGIN_ROOT,
    );
    assert.deepEqual(res, { decision: "allow" });
  });

  it("rewrites TypeName='self' during a harness run using .harness/plan.json role/model", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-hook-test-"));
    try {
      fs.mkdirSync(path.join(tmp, ".harness"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".harness", "plan.json"),
        JSON.stringify({
          nodes: {
            "explore-live-outcomes": { id: "explore-live-outcomes", role: "explore", status: "pending" },
            "plan-optimisation": { id: "plan-optimisation", role: "plan", status: "pending" },
            "cheap-worker": { id: "cheap-worker", role: "worker", model: "flash_lite", status: "pending" },
          },
        }),
      );

      const exploreRes = evaluateHook(
        {
          cwd: tmp,
          toolCall: {
            name: "invoke_subagent",
            args: {
              TypeName: "self",
              Role: "Live Outcome Analyst",
              Prompt: `You are the EXPLORE phase of a harness plan. cwd=${tmp}, nodeId=explore-live-outcomes.`,
            },
          },
        },
        PLUGIN_ROOT,
      );
      assert.deepEqual(exploreRes.overwrite, { Model: "flash" });

      const planRes = evaluateHook(
        {
          cwd: tmp,
          toolCall: {
            name: "invoke_subagent",
            args: {
              TypeName: "self",
              Model: "inherit",
              Role: "Planner",
              Prompt: `cwd=${tmp}, nodeId=plan-optimisation. Call harness_node_status.`,
            },
          },
        },
        PLUGIN_ROOT,
      );
      assert.deepEqual(planRes.overwrite, { Model: "pro" });

      const nodeModelRes = evaluateHook(
        {
          cwd: tmp,
          toolCall: {
            name: "invoke_subagent",
            args: {
              TypeName: "fixer",
              Prompt: `cwd=${tmp}, nodeId=cheap-worker`,
            },
          },
        },
        PLUGIN_ROOT,
      );
      assert.deepEqual(nodeModelRes.overwrite, { Model: "flash_lite" });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("does not interfere with unrelated non-harness subagent invocations", () => {
    const res = evaluateHook(
      {
        toolCall: {
          name: "invoke_subagent",
          args: { TypeName: "self", Role: "Helper", Prompt: "Summarize this markdown file." },
        },
      },
      PLUGIN_ROOT,
    );
    assert.deepEqual(res, { decision: "allow" });
  });
});
