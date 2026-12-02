#!/usr/bin/env node
/**
 * PreToolUse hook for `invoke_subagent`.
 *
 * Guarantees that harness subagent invocations NEVER fall back to `inherit`
 * (the orchestrator's model). Reads canonical `model:` tiers from `agents/*.md`
 * and falls back to `<cwd>/.harness/plan.json` / phase hints when a harness
 * node is dispatched through a non-harness agent type (e.g., `self`/`research`).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, "..");

const EXPLICIT_TIERS = new Set(["flash_lite", "flash", "pro"]);

const FALLBACK_AGENT_MODELS = {
  explorer: "flash",
  librarian: "flash",
  fixer: "flash",
  observer: "flash",
  designer: "pro",
  oracle: "pro",
  council: "pro",
  promoter: "pro",
};

const ROLE_MODELS = {
  explore: "flash",
  worker: "flash",
  support: "flash",
  plan: "pro",
  critic: "pro",
  promoter: "pro",
};

/** Parse `name:` and `model:` from YAML frontmatter of `agents/*.md`. */
export function loadAgentModels(pluginRoot = PLUGIN_ROOT) {
  const models = { ...FALLBACK_AGENT_MODELS };
  const agentsDir = path.join(pluginRoot, "agents");
  if (!fs.existsSync(agentsDir)) return models;

  for (const entry of fs.readdirSync(agentsDir)) {
    if (!entry.endsWith(".md")) continue;
    const raw = fs.readFileSync(path.join(agentsDir, entry), "utf-8");
    const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) continue;
    const nameMatch = fm[1].match(/^name:\s*([^\s#]+)/m);
    const modelMatch = fm[1].match(/^model:\s*([^\s#]+)/m);
    const name = nameMatch?.[1]?.trim();
    const model = modelMatch?.[1]?.trim();
    if (name && model && EXPLICIT_TIERS.has(model)) {
      models[name] = model;
    }
  }
  return models;
}

function extractPromptField(prompt, key) {
  const re = new RegExp(`\\b${key}\\s*[:=]\\s*["'\`]?([^\\s,"'\`\\)\\]]+)`, "i");
  const raw = prompt.match(re)?.[1] ?? null;
  return raw ? raw.replace(/[.,;:]+$/, "") : null;
}

function loadPlanNode(cwd, nodeId) {
  if (!cwd) return null;
  const planFile = path.join(cwd, ".harness", "plan.json");
  if (!fs.existsSync(planFile)) return null;
  try {
    const plan = JSON.parse(fs.readFileSync(planFile, "utf-8"));
    const nodes = plan?.nodes ?? {};
    if (nodeId && nodes[nodeId]) return nodes[nodeId];
    return null;
  } catch {
    return null;
  }
}

function isHarnessContext(prompt, role, cwd, nodeId) {
  if (
    /\bharness_(node_status|plan_status|add_node|plan_open|plan_report)\b/i.test(prompt) ||
    /\bnodeId\s*[:=]/i.test(prompt) ||
    /\.harness\//i.test(prompt) ||
    /\bharness\s+plan\b/i.test(prompt)
  ) {
    return true;
  }
  if (nodeId && loadPlanNode(cwd, nodeId)) {
    return true;
  }
  if (/\b(explore|plan|worker|critic|promoter)\s+phase\b/i.test(prompt)) {
    return true;
  }
  if (/\bharness\b/i.test(role)) {
    return true;
  }
  return false;
}

function inferTierFromText(prompt, role) {
  const text = `${role} ${prompt}`;
  if (/\b(phase\s+explore|explore\s+phase|role\s*[:=]\s*explore|explorer|librarian)\b/i.test(text)) {
    return "flash";
  }
  if (/\b(phase\s+worker|worker\s+phase|role\s*[:=]\s*worker|fixer|observer)\b/i.test(text)) {
    return "flash";
  }
  if (/\b(phase\s+(plan|critic|promoter)|(plan|critic|promoter)\s+phase|role\s*[:=]\s*(plan|critic|promoter)|oracle|council|promoter|designer)\b/i.test(text)) {
    return "pro";
  }
  return "flash";
}

/**
 * Decide whether to allow as-is or overwrite `Model` on an `invoke_subagent` call.
 */
export function evaluateHook(payload, pluginRoot = PLUGIN_ROOT) {
  const args = payload?.toolCall?.args ?? {};
  const typeName = typeof args.TypeName === "string" ? args.TypeName.trim() : "";
  const requestedModel = typeof args.Model === "string" ? args.Model.trim() : "";
  const prompt = typeof args.Prompt === "string" ? args.Prompt : "";
  const role = typeof args.Role === "string" ? args.Role : "";

  const promptCwd = extractPromptField(prompt, "cwd");
  const effectiveCwd = promptCwd || (typeof payload?.cwd === "string" ? payload.cwd : "");
  const nodeId = extractPromptField(prompt, "nodeId");
  const planNode = loadPlanNode(effectiveCwd, nodeId);

  const agentModels = loadAgentModels(pluginRoot);
  const canonicalAgentModel = agentModels[typeName];

  // Case 1: One of the 8 harness subagents.
  if (canonicalAgentModel) {
    if (EXPLICIT_TIERS.has(requestedModel)) {
      return { decision: "allow" };
    }
    const planModel =
      typeof planNode?.model === "string" && EXPLICIT_TIERS.has(planNode.model)
        ? planNode.model
        : null;
    const targetModel = planModel || canonicalAgentModel;
    return {
      decision: "allow",
      overwrite: { Model: targetModel },
      reason: `agentic-harness: enforcing Model="${targetModel}" for subagent "${typeName}" instead of inheriting the orchestrator model.`,
    };
  }

  // Case 2: Non-harness TypeName (e.g. `self`, `research`) used inside a harness run.
  if (isHarnessContext(prompt, role, effectiveCwd, nodeId)) {
    if (EXPLICIT_TIERS.has(requestedModel)) {
      return { decision: "allow" };
    }
    const planModel =
      typeof planNode?.model === "string" && EXPLICIT_TIERS.has(planNode.model)
        ? planNode.model
        : null;
    const roleModel = planNode?.role ? ROLE_MODELS[planNode.role] : null;
    const targetModel = planModel || roleModel || inferTierFromText(prompt, role);
    return {
      decision: "allow",
      overwrite: { Model: targetModel },
      reason: `agentic-harness: enforcing Model="${targetModel}" for harness invocation (TypeName="${typeName || "unknown"}") instead of inheriting the orchestrator model.`,
    };
  }

  // Case 3: Unrelated non-harness subagent call.
  return { decision: "allow" };
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }
  const result = evaluateHook(payload);
  process.stdout.write(JSON.stringify(result) + "\n");
}
