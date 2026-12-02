---
trigger: model_decision
description: >-
  Apply the Fryxell Agentic Harness protocol when coordinating non-trivial,
  multi-step engineering tasks that involve planning, subagent delegation,
  independent verification, or multi-file changes.
---

# Agentic Harness Protocol

Untuk tugas non-trivial (multi-file, butuh riset + implementasi + verifikasi, atau didelegasikan ke subagent):

1. **Buka plan dulu** via tool MCP `harness_plan_open` (sertakan `cwd` = root workspace absolut) sebelum mendelegasikan pekerjaan.
2. **Definisikan DAG eksplisit** via `harness_add_node` dengan `role` (`explore`, `plan`, `worker`, `critic`, `promoter`), `deps`, dan `acceptance` yang bisa dibuktikan.
3. **Pisahkan worker dan critic**: delegasikan eksekusi ke `fixer`/`designer`, lalu verifikasi independen ke `oracle`, `observer`, atau `council`. Sertakan `nodeId` dan `cwd` dalam prompt subagent agar tiap subagent memperbarui status nodenya sendiri lewat `harness_node_status`.
4. **Selalu eksplisit soal `Model` (JANGAN `inherit`)**: setiap panggilan `invoke_subagent` pada tugas harness WAJIB memakai subagent sesuai fase (bukan `TypeName: "self"`) dan menyertakan parameter `Model` eksplisit sesuai tier-nya (`flash` untuk `explorer`/`librarian`/`fixer`/`observer`, `pro` untuk `oracle`/`designer`/`council`/`promoter` — atau `flash_lite` bila cukup). Jangan pernah mengosongkan `Model` atau mengirim `Model: "inherit"`.
5. **Patuhi budget pressure** dari `harness_plan_status`: bila `pressure > 0.9`, degradasi ke cek deterministik (test/lint); bila `>= 1.0`, hentikan dan laporkan hasil parsial.
6. **Patuhi kebijakan error**: `missing_info` → re-plan (bukan retry ulang), `transient` → retry terbatas, `tool_misuse` → perbaiki argumen, `fatal` → halt & laporkan.
7. **Finalisasi** dengan `harness_plan_report` (tulis `.harness/report.md`), lalu delegasikan ke `promoter` bila hasil perlu dikomunikasikan (docs/changelog/PR summary).

Jangan pakai harness untuk pertanyaan singkat, lookup tunggal, atau edit kecil (<20 baris pada 1 file) — kerjakan langsung.
