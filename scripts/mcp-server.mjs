#!/usr/bin/env node
/**
 * agentic-harness MCP Server — "tulang punggung" (backbone) ala Fryxell/data4sci.
 *
 * Port native untuk Antigravity dari https://github.com/asofyan/pi-agentic-harness.
 * Zero external dependencies — menggunakan JSON-RPC 2.0 (MCP stdio transport).
 *
 * Tools (dipanggil oleh orchestrator & subagents):
 *   harness_plan_open      mulai/atur ulang satu plan aktif per project
 *   harness_add_node       tambah node (fase Fryxell: explore/plan/worker/critic/promoter/support)
 *   harness_node_status    transisi status node + catat bukti + tagih budget
 *   harness_plan_status    snapshot plan: node, completion, budget pressure, guidance
 *   harness_plan_report    finalisasi: tulis .harness/report.md (fase promoter)
 *
 * Penyimpanan: <cwd>/.harness/plan.json + report.md. Ditulis atomik + file lock
 * lintas-proses agar aman dipakai subagents paralel.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

// ------------------------------------------------------------------ config ---

const SERVER_INFO = {
  name: "agentic-harness",
  version: "1.0.0",
};

const SERVER_INSTRUCTIONS = [
  "Agentic Harness backbone (Fryxell/data4sci loop): explore -> plan -> worker -> critic -> promoter.",
  "Always pass `cwd` (workspace root absolute path) when calling harness_* tools so state is stored in `<workspace>/.harness/plan.json`.",
  "Track every delegated unit of work as a DAG node with dependencies and concrete acceptance criteria.",
  "When delegating via `invoke_subagent`, always use the phase-aligned harness subagent and pass its explicit `Model` tier (`flash` or `pro`), never `inherit` and never `TypeName: \"self\"`.",
].join(" ");

const DEFAULTS = {
  maxCalls: 40,
  maxSeconds: 3600,
};

const VALID_ROLES = new Set([
  "explore",
  "plan",
  "worker",
  "critic",
  "promoter",
  "support",
]);

const ROLE_DEFAULT_MODEL = {
  explore: "flash",
  worker: "flash",
  support: "flash",
  plan: "pro",
  critic: "pro",
  promoter: "pro",
};

const EXPLICIT_MODELS = new Set(["flash_lite", "flash", "pro"]);

const VALID_STATUSES = new Set([
  "running",
  "done",
  "failed",
  "blocked",
]);

// Discovered default workspace root (updated from MCP roots/list if client supports it)
let defaultWorkspaceCwd = process.cwd();

// ------------------------------------------------------------------- state ---

function resolveCwd(cwdParam) {
  if (typeof cwdParam === "string" && cwdParam.trim().length > 0) {
    return path.resolve(cwdParam.trim());
  }
  return defaultWorkspaceCwd;
}

function harnessDir(cwd) {
  return path.join(cwd, ".harness");
}

function planPath(cwd) {
  return path.join(harnessDir(cwd), "plan.json");
}

function lockPath(cwd) {
  return path.join(harnessDir(cwd), ".lock");
}

/** Cross-process file lock (safe across parallel subagents). */
async function withLock(cwd, fn) {
  const lock = lockPath(cwd);
  fs.mkdirSync(harnessDir(cwd), { recursive: true });
  const deadline = Date.now() + 5000;
  let fd;
  while (fd === undefined) {
    try {
      fd = fs.openSync(lock, "wx");
    } catch {
      if (Date.now() > deadline) {
        throw new Error("harness: timeout menunggu file lock (.harness/.lock)");
      }
      await new Promise((r) => setTimeout(r, 50));
      try {
        if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs > 10_000) {
          fs.unlinkSync(lock);
        }
      } catch {
        // ignore race while removing stale lock
      }
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lock); } catch { /* ignore */ }
  }
}

function loadPlan(cwd) {
  const p = planPath(cwd);
  if (!fs.existsSync(p)) {
    throw new Error(
      `Belum ada plan di ${p}. Panggil harness_plan_open dulu (atau minta orchestrator membuat plan).`,
    );
  }
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

function savePlan(cwd, plan) {
  fs.mkdirSync(harnessDir(cwd), { recursive: true });
  const tmp = `${planPath(cwd)}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(plan, null, 2));
  fs.renameSync(tmp, planPath(cwd));
}

function pressureOf(plan) {
  const b = plan.budget;
  const calls = b.maxCalls > 0 ? b.callsUsed / b.maxCalls : 0;
  const time = b.maxSeconds > 0 ? (Date.now() - b.startedAt) / 1000 / b.maxSeconds : 0;
  return Math.max(calls, time);
}

function guidanceFor(p) {
  if (p >= 1.0) return "HALT: budget habis. Berhenti, laporkan hasil parsial.";
  if (p > 0.9) return "DEGRADE: skor. Lewati LLM judge/critic mahal; pakai cek deterministik (test/lint) saja.";
  if (p > 0.7) return "WASPADA: hemat. Prioritaskan node kritikal; hindari riset ekspansif.";
  return "OK: jalankan plan penuh.";
}

function snapshot(cwd) {
  const plan = loadPlan(cwd);
  const nodes = Object.values(plan.nodes);
  const done = nodes.filter((n) => n.status === "done").length;
  const p = pressureOf(plan);
  return {
    planId: plan.id,
    cwd,
    goal: plan.goal,
    nodes: nodes.map((n) => ({
      id: n.id,
      role: n.role,
      model: n.model ?? ROLE_DEFAULT_MODEL[n.role] ?? "flash",
      status: n.status,
      deps: n.deps,
      acceptance: n.acceptance,
      note: n.note,
    })),
    done,
    total: nodes.length,
    pct: nodes.length ? Math.round((done / nodes.length) * 100) : 0,
    failed: nodes.filter((n) => n.status === "failed").map((n) => n.id),
    blocked: nodes.filter((n) => n.status === "blocked").map((n) => n.id),
    pressure: Number(p.toFixed(4)),
    guidance: guidanceFor(p),
    budget: {
      callsUsed: plan.budget.callsUsed,
      maxCalls: plan.budget.maxCalls,
      maxSeconds: plan.budget.maxSeconds,
    },
    traceTail: plan.trace.slice(-8).map((t) => t.ts),
  };
}

function validateDepsAndCycles(nodes, id, deps) {
  for (const d of deps) {
    if (!nodes[d]) {
      throw new Error(`harness_add_node: deps tak dikenal: ${d}`);
    }
    if (d === id) {
      throw new Error(`harness_add_node: cycle — node tidak boleh tergantung pada dirinya sendiri: ${id}`);
    }
  }
  // Check transitive cycle (defensive, in case node existed or graph mutated)
  const visited = new Set();
  const stack = [...deps];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === id) {
      throw new Error(`harness_add_node: cycle terdeteksi melalui dependensi ${id}`);
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    const depNode = nodes[cur];
    if (depNode && Array.isArray(depNode.deps)) {
      for (const next of depNode.deps) stack.push(next);
    }
  }
}

// ------------------------------------------------------------ tool schemas ---

const CWD_PROP = {
  type: "string",
  description: "Absolute path ke root workspace/project tempat .harness/ disimpan (opsional; default workspace root).",
};

const TOOLS = [
  {
    name: "harness_plan_open",
    description:
      "Mulai (atau reset) plan aktif untuk project ini. Goal = satu kalimat hasil akhir. Semua phase Fryxell: explore -> plan -> worker -> critic -> promoter.",
    inputSchema: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description: "Hasil akhir yang ingin dicapai, satu kalimat.",
        },
        reset: {
          type: "boolean",
          description: "true (default) = buang plan lama & mulai baru; false = pertahankan plan yang ada jika sudah terbuka.",
        },
        maxCalls: {
          type: "number",
          description: "Batasan unit kerja/budget (default 40).",
        },
        maxSeconds: {
          type: "number",
          description: "Batasan durasi budget dalam detik (default 3600).",
        },
        cwd: CWD_PROP,
      },
      required: ["goal"],
    },
  },
  {
    name: "harness_add_node",
    description:
      "Tambah satu node (unit kerja) ke plan dengan fase role, dependensi (DAG), dan kriteria terima (acceptance).",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "ID unik node, kebab-case (mis. impl-auth).",
        },
        role: {
          type: "string",
          enum: ["explore", "plan", "worker", "critic", "promoter", "support"],
          description: "Fase Fryxell untuk node ini.",
        },
        task: {
          type: "string",
          description: "Apa yang harus dikerjakan node ini.",
        },
        deps: {
          type: "array",
          items: { type: "string" },
          description: "Daftar nodeId yang harus selesai dulu.",
        },
        acceptance: {
          type: "string",
          description: "Kriteria terima / bukti selesai (mis. test hijau).",
        },
        model: {
          type: "string",
          description: "Model/tier yang akan mengerjakan (opsional).",
        },
        cwd: CWD_PROP,
      },
      required: ["nodeId", "role", "task"],
    },
  },
  {
    name: "harness_node_status",
    description:
      "Transisi status node: running -> done | failed | blocked. Wajib memberi note (bukti/alasannya). done = acceptance terpenuhi. failed = sertakan kelas error: transient | tool_misuse | missing_info | fatal. Tagih 1 unit budget per panggilan.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "ID node yang akan diperbarui.",
        },
        status: {
          type: "string",
          enum: ["running", "done", "failed", "blocked"],
          description: "Status baru node.",
        },
        note: {
          type: "string",
          description: "Bukti / alasan singkat (wajib) — path:line, output test, atau kelas error.",
        },
        evidence: {
          type: "string",
          description: "Bukti detail opsional.",
        },
        cwd: CWD_PROP,
      },
      required: ["nodeId", "status", "note"],
    },
  },
  {
    name: "harness_plan_status",
    description:
      "Snapshot plan aktif: semua node + status, completion %, pressure budget, dan guidance degradasi.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: CWD_PROP,
      },
    },
  },
  {
    name: "harness_plan_report",
    description:
      "Finalisasi pekerjaan: tulis .harness/report.md (ringkasan goal, node, status, budget, trace). Dipakai fase promoter & verifikasi akhir critic/orchestrator.",
    inputSchema: {
      type: "object",
      properties: {
        outcome: {
          type: "string",
          description: "Hasil akhir / keputusan (ok, failed_verify, dst.).",
        },
        communicate: {
          type: "boolean",
          description: "true = tambahkan bagian draf komunikasi/announcement.",
        },
        cwd: CWD_PROP,
      },
    },
  },
];

// ----------------------------------------------------------- tool handlers ---

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

async function handleToolCall(name, args = {}) {
  const cwd = resolveCwd(args.cwd);

  switch (name) {
    case "harness_plan_open": {
      if (typeof args.goal !== "string" || !args.goal.trim()) {
        throw new Error("harness_plan_open: `goal` wajib diisi (string tidak kosong).");
      }
      return withLock(cwd, () => {
        if (args.reset === false && fs.existsSync(planPath(cwd))) {
          const snap = snapshot(cwd);
          return textResult(`Plan sudah ada (reset=false):\n${JSON.stringify(snap, null, 2)}`);
        }
        const now = Date.now();
        const plan = {
          id: `plan-${now.toString(36)}`,
          goal: args.goal.trim(),
          createdAt: now,
          nodes: {},
          trace: [],
          budget: {
            maxCalls: typeof args.maxCalls === "number" && args.maxCalls > 0 ? args.maxCalls : DEFAULTS.maxCalls,
            callsUsed: 0,
            maxSeconds: typeof args.maxSeconds === "number" && args.maxSeconds > 0 ? args.maxSeconds : DEFAULTS.maxSeconds,
            startedAt: now,
          },
        };
        savePlan(cwd, plan);
        return textResult(`Plan dibuka: ${plan.id}\n${JSON.stringify(snapshot(cwd), null, 2)}`);
      });
    }

    case "harness_add_node": {
      if (typeof args.nodeId !== "string" || !args.nodeId.trim()) {
        throw new Error("harness_add_node: `nodeId` wajib diisi.");
      }
      if (!VALID_ROLES.has(args.role)) {
        throw new Error(`harness_add_node: role tidak valid: ${args.role}`);
      }
      if (typeof args.task !== "string" || !args.task.trim()) {
        throw new Error("harness_add_node: `task` wajib diisi.");
      }
      const deps = Array.isArray(args.deps) ? args.deps : [];
      return withLock(cwd, () => {
        const plan = loadPlan(cwd);
        if (plan.nodes[args.nodeId]) {
          return textResult(`Node ${args.nodeId} sudah ada — skip. ${JSON.stringify(snapshot(cwd))}`);
        }
        validateDepsAndCycles(plan.nodes, args.nodeId, deps);
        const normalizedModel =
          typeof args.model === "string" && EXPLICIT_MODELS.has(args.model.trim())
            ? args.model.trim()
            : ROLE_DEFAULT_MODEL[args.role] ?? "flash";
        plan.nodes[args.nodeId] = {
          id: args.nodeId,
          role: args.role,
          task: args.task,
          deps,
          acceptance: args.acceptance,
          model: normalizedModel,
          status: "pending",
        };
        savePlan(cwd, plan);
        return textResult(`Node ${args.nodeId} (${args.role}) ditambahkan. ${JSON.stringify(snapshot(cwd))}`);
      });
    }

    case "harness_node_status": {
      if (typeof args.nodeId !== "string" || !args.nodeId.trim()) {
        throw new Error("harness_node_status: `nodeId` wajib diisi.");
      }
      if (!VALID_STATUSES.has(args.status)) {
        throw new Error(`harness_node_status: status tidak valid: ${args.status}`);
      }
      if (typeof args.note !== "string" || !args.note.trim()) {
        throw new Error("harness_node_status: `note` (bukti/alasan) wajib diisi.");
      }
      return withLock(cwd, () => {
        const plan = loadPlan(cwd);
        const node = plan.nodes[args.nodeId];
        if (!node) {
          throw new Error(`harness_node_status: node tak dikenal: ${args.nodeId}`);
        }
        node.status = args.status;
        node.note = args.note;
        if (typeof args.evidence === "string" && args.evidence.length > 0) {
          node.evidence = args.evidence;
        }
        plan.budget.callsUsed += 1;
        plan.trace.push({
          ts: Date.now(),
          nodeId: node.id,
          status: args.status,
          note: args.note,
        });
        savePlan(cwd, plan);
        return textResult(`Node ${args.nodeId} -> ${args.status}. ${JSON.stringify(snapshot(cwd))}`);
      });
    }

    case "harness_plan_status": {
      return textResult("Plan aktif:\n" + JSON.stringify(snapshot(cwd), null, 2));
    }

    case "harness_plan_report": {
      return withLock(cwd, () => {
        const s = snapshot(cwd);
        const report = [
          `# Harness Report — ${s.planId}`,
          "",
          `**Goal:** ${s.goal}`,
          `**Outcome:** ${args.outcome ?? "—"}`,
          `**Completion:** ${s.pct}% (${s.done}/${s.total}) — budget ${s.budget.callsUsed}/${s.budget.maxCalls}, pressure ${s.pressure.toFixed(2)}`,
          "",
          "## Nodes",
          "",
          ...s.nodes.map(
            (n) =>
              `- [${n.status}] \`${n.id}\` (${n.role})${n.note ? ` — ${n.note}` : ""}${n.deps.length ? ` (deps: ${n.deps.join(", ")})` : ""}`,
          ),
          "",
          `**Guidance:** ${s.guidance}`,
        ];
        if (args.communicate) {
          report.push(
            "",
            "## Komunikasi (promoter)",
            "",
            "- (menunggu draf promoter: changelog / release note / announcement)",
          );
        }
        const out = report.join("\n");
        fs.mkdirSync(harnessDir(cwd), { recursive: true });
        fs.writeFileSync(path.join(harnessDir(cwd), "report.md"), out);
        return textResult(out);
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ------------------------------------------------------ JSON-RPC stdio MCP ---

let nextOutboundId = 1;
const pendingClientRequests = new Map();
let clientSupportsRoots = false;

function sendMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  sendMessage({ jsonrpc: "2.0", id, error: err });
}

function requestClientRoots() {
  if (!clientSupportsRoots) return;
  const id = `roots-${nextOutboundId++}`;
  pendingClientRequests.set(id, (resp) => {
    try {
      const roots = resp?.result?.roots;
      if (Array.isArray(roots) && roots.length > 0 && typeof roots[0]?.uri === "string") {
        const uri = roots[0].uri;
        if (uri.startsWith("file://")) {
          defaultWorkspaceCwd = fileURLToPath(uri);
        }
      }
    } catch {
      // keep fallback process.cwd()
    }
  });
  sendMessage({ jsonrpc: "2.0", id, method: "roots/list", params: {} });
}

async function handleRequest(msg) {
  // Handle response to a server-initiated request (e.g., roots/list)
  if (msg.id !== undefined && msg.method === undefined) {
    const cb = pendingClientRequests.get(msg.id);
    if (cb) {
      pendingClientRequests.delete(msg.id);
      cb(msg);
    }
    return;
  }

  const { id, method, params } = msg;

  // Notifications (no id)
  if (id === undefined) {
    if (method === "notifications/initialized" || method === "notifications/roots/list_changed") {
      requestClientRoots();
    }
    return;
  }

  try {
    switch (method) {
      case "initialize": {
        const clientVersion = typeof params?.protocolVersion === "string"
          ? params.protocolVersion
          : "2025-03-26";
        clientSupportsRoots = Boolean(params?.capabilities?.roots);
        sendResult(id, {
          protocolVersion: clientVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        });
        return;
      }

      case "ping": {
        sendResult(id, {});
        return;
      }

      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        return;
      }

      case "tools/call": {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        try {
          const result = await handleToolCall(toolName, toolArgs);
          sendResult(id, result);
        } catch (err) {
          sendResult(id, {
            content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
            isError: true,
          });
        }
        return;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  handleRequest(parsed).catch((err) => {
    process.stderr.write(`[agentic-harness] unhandled error: ${err}\n`);
  });
});

process.stdin.on("end", () => {
  process.exit(0);
});
