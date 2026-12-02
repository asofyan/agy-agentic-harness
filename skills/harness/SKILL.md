---
name: harness
description: >-
  Run a Fryxell-style agentic harness loop (explore -> plan -> worker -> critic -> promoter)
  using the harness_* MCP tools and phase-aligned subagents. Use when the user invokes /harness
  or requests structured multi-agent execution with DAG tracking, budget control, and independent review.
---

# Agentic Harness Orchestrator (`/harness`)

Jalankan pekerjaan non-trivial melalui loop eksplisit **explore → plan → worker → critic → promoter**
dengan state DAG di `<workspace>/.harness/plan.json` dan laporan akhir di `<workspace>/.harness/report.md`.

Selalu sertakan `cwd` (path absolut workspace aktif) saat memanggil tool MCP `harness_*`, dan
cantumkan `cwd` + `nodeId` di setiap prompt saat memanggil `invoke_subagent`.

## Model Tier Policy (WAJIB)

- **JANGAN pernah pakai `Model: "inherit"`** dan **JANGAN mengosongkan parameter `Model`** saat memanggil `invoke_subagent` — selalu kirim tier model eksplisit sesuai tabel Subagent Roster (`flash_lite`, `flash`, atau `pro`).
- **JANGAN gunakan `TypeName: "self"`** untuk node harness (karena `self` mewarisi model mahal orchestrator). Selalu pilih subagent yang sesuai fase (`explorer`, `librarian`, `fixer`, `designer`, `observer`, `oracle`, `council`, `promoter`).
- Kebijakan tier model harness ini **mengalahkan** aturan workspace umum (mis. `AGENTS.md` yang menyuruh spawn model berat), dan ditegakkan otomatis oleh hook `PreToolUse` (`hooks.json`).

## The Loop

1. **Open plan** — panggil `harness_plan_open(goal="<satu kalimat hasil akhir>", cwd="<workspace>")`.
2. **Build DAG** — tambahkan node awal via `harness_add_node` dengan `role`, `deps`, dan `acceptance` konkret:
   - `explore` → delegasikan ke `explorer` (pemetaan kode) dan/atau `librarian` (dok/API eksternal).
   - `plan` → delegasikan ke `oracle` untuk menyusun arsitektur, memecah node `worker`/`critic`/`promoter`, dan menetapkan `acceptance`.
   - `worker` → delegasikan node independen secara paralel ke `fixer` (kode/test) atau `designer` (UI/UX). Gunakan `Workspace: "share"` bila beberapa worker mengedit file bersamaan agar tidak bentrok, atau pastikan scope file terpisah.
   - `critic` → **worker tidak boleh menilai karyanya sendiri.** Delegasikan verifikasi ke `oracle` (code review & penyederhanaan), `observer` (bukti screenshot/PDF/diagram), atau `council` (keputusan berisiko tinggi yang butuh konsensus paralel).
   - `promoter` → setelah critic menyatakan `done`, panggil `harness_plan_report(outcome="ok", communicate=true, cwd="<workspace>")` dan delegasikan ke `promoter` bila perlu changelog, release note, update README/docs, atau ringkasan PR.
3. **Monitor pressure** — panggil `harness_plan_status(cwd="<workspace>")` antar fase:
   - `pressure <= 0.7` → jalankan plan penuh.
   - `pressure > 0.7` → hemat, prioritaskan node kritikal, hindari riset ekspansif.
   - `pressure > 0.9` → **DEGRADE**: lewati critic/council LLM mahal, gunakan cek deterministik (test/lint/build).
   - `pressure >= 1.0` → **HALT**: berhenti, tulis `harness_plan_report`, laporkan hasil parsial secara jujur.

## Failure Policy

Saat sebuah subagent menandai node `failed` atau `blocked`:

| Kondisi / Kelas Error | Tindakan Orchestrator |
|---|---|
| `missing_info` | **Re-plan** (panggil `explorer`/`librarian` + `oracle`) — JANGAN retry membabi buta. |
| `transient` | Retry node yang sama (maks. 2x) dengan catatan konteks tambahan. |
| `tool_misuse` | Perbaiki parameter/instruksi prompt lalu jalankan ulang node. |
| `fatal` | Hentikan jalur terkait, tulis `harness_plan_report(outcome="failed")`, laporkan ke user. |
| `blocked` (dari critic) | Kembalikan ke worker (`fixer`/`designer`) dengan daftar revisi spesifik dari critic, lalu verifikasi ulang. |

## Subagent Roster

| Subagent | Fase | Model Tier | Kapan dipakai |
|---|---|---|---|
| `explorer` | `explore` | `flash` | Pemetaan codebase paralel sebelum planning |
| `librarian` | `explore` | `flash` | Dok resmi, API signature, perilaku versi-spesifik |
| `oracle` | `plan` / `critic` | `pro` | Desain DAG/arsitektur, review kode, debugging buntu (>2 percobaan) |
| `fixer` | `worker` | `flash` | Eksekusi implementasi & test pada node yang sudah jelas |
| `designer` | `worker` | `pro` | Implementasi UI/UX responsif & aksesibel |
| `observer` | `critic` | `flash` | Analisis faktual screenshot, PDF, diagram |
| `council` | `critic` | `pro` | Konsensus multi-perspektif untuk keputusan berisiko tinggi |
| `promoter` | `promoter` | `pro` | Changelog, release note, update docs, ringkasan PR |
