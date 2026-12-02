# agy-agentic-harness (`agentic-harness`)

Fryxell-style **agentic harness backbone** for **Google Antigravity** (App, CLI `agy`, and IDE extensions) — ported from [`asofyan/pi-agentic-harness`](https://github.com/asofyan/pi-agentic-harness).

Provides an explicit **explore → plan → worker → critic → promoter** loop backed by a DAG plan (`.harness/plan.json`), budget pressure tracking, atomic cross-process locking, and 8 phase-aligned subagents.

Inspired by Scott Fryxell's *[The Harness Is the Thing](https://scott-fryxell.github.io/blog/the-harness-is-the-thing/)* and the *[Building an Advanced Agentic Harness](https://data4sci.com/blog/building-an-advanced-agentic-harness)* series.

## What's inside

| Component | Path | What it does |
|---|---|---|
| **Plugin manifest** | `plugin.json` | Registers the `agentic-harness` plugin, logo, and starter prompts. |
| **MCP server** | `mcp_config.json` + `scripts/mcp-server.mjs` | Zero-dependency Node.js stdio MCP server exposing 5 eager tools (`harness_plan_open`, `harness_add_node`, `harness_node_status`, `harness_plan_status`, `harness_plan_report`). Writes atomically with a cross-process file lock to `<workspace>/.harness/plan.json` and `report.md`. |
| **8 Custom subagents** | `agents/*.md` | Phase-aligned subagents with `inheritMcp: true` and strict Harness Protocol enforcement. |
| **Model Guard Hook** | `hooks.json` + `scripts/enforce-subagent-model.mjs` | `PreToolUse` hook on `invoke_subagent` that rewrites omitted or `inherit` `Model` arguments to each subagent's explicit tier (`flash` / `pro`) so harness runs never inherit the orchestrator's model. |
| **Orchestrator skill** | `skills/harness/SKILL.md` | Triggered via `/harness` in chat to run the full loop. |
| **Protocol rule** | `rules/harness-protocol.md` | `model_decision` rule that guides non-trivial delegated work without interrupting quick Q&A. |

### Bundled Subagents

| Agent | Fryxell Phase | Model Tier | Role |
|---|---|---|---|
| `explorer` | **explore** | `flash` | Fast parallel codebase discovery (`path:line` summaries) |
| `librarian` | **explore** | `flash` | Official docs, API signatures, version-specific behavior |
| `oracle` | **plan** + **critic** | `pro` | Architecture/DAG planning & independent code review (also selectable via `agy --agent oracle`) |
| `fixer` | **worker** | `flash` | Bounded implementation & test execution |
| `designer` | **worker** | `pro` | Responsive, accessible UI/UX execution |
| `observer` | **critic** | `flash` | Structured factual observations from screenshots, PDFs, diagrams |
| `council` | **critic** | `pro` | Multi-perspective parallel consensus for high-stakes decisions |
| `promoter` | **promoter** | `pro` | Changelogs, release notes, docs, PR summaries |

## Prerequisites

- Node.js >= 18 (uses built-in ESM modules only — zero `npm install` needed).
- Antigravity CLI (`agy`), Antigravity App, or Antigravity IDE extension.

## Install & Validate

```bash
# Validate manifest, MCP server config, skills, rules, and subagents
agy plugin validate --strict ~/web/agy-agentic-harness

# Install into your local Antigravity profile
agy plugin install ~/web/agy-agentic-harness

# Verify it is active
agy plugin list
```

## Usage

Start any non-trivial task with `/harness <your task>` (or describe a complex multi-step task so the `harness-protocol` rule activates):

```text
1. harness_plan_open      goal = one sentence, cwd = <workspace>
2. harness_add_node       nodes per phase: explore -> plan -> worker -> critic -> promoter (deps + acceptance)
3. invoke_subagent        delegate each node to explorer / librarian / oracle / fixer / designer / observer / council / promoter
4. harness_plan_status    check completion % & budget pressure (> 0.9 -> degrade to deterministic tests/lint)
5. harness_plan_report    finalize <workspace>/.harness/report.md, then promoter communicates the work
```

### Failure Policy

- `missing_info` → **re-plan** (not blind retry)
- `transient` → retry with bounded attempts
- `tool_misuse` → self-correct arguments/prompt
- `fatal` → halt and report partial results

## Directory Layout

```text
agy-agentic-harness/
├── plugin.json
├── hooks.json
├── mcp_config.json
├── assets/logo.svg
├── scripts/
│   ├── enforce-subagent-model.mjs
│   └── mcp-server.mjs
├── agents/
│   ├── council.md
│   ├── designer.md
│   ├── explorer.md
│   ├── fixer.md
│   ├── librarian.md
│   ├── observer.md
│   ├── oracle.md
│   └── promoter.md
├── skills/
│   └── harness/SKILL.md
├── rules/
│   └── harness-protocol.md
├── LICENSE
└── README.md
```

## License

MIT — see [LICENSE](LICENSE).
