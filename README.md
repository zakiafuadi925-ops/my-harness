# my-harness

TypeScript AI agent harness berbasis 9Router untuk inferensi LLM, _tool_ akses file lokal bersandboxing, dan telemetri `JSONL` per-_run_ melalui `JsonlRunLogger`.

## Ringkasan Arsitektur

- **`index.ts`**: _Entry point_ CLI, registrasi _tool_ (`list_dir`, `read_file`), inisialisasi `JsonlRunLogger`, dan pencetakan path log ke `stderr`.
- **`harness.ts`**: Loop eksekusi `AgentHarness`, pemanggilan 9Router (dengan _fallback_ parser SSE dan status HTTP asli di `llm_response`), pemangkasan _tool output_ lama, serta `flush()` di blok `finally`.
- **`sandbox.ts`**: Validasi path dan resolusi target di dalam _sandbox root_.
- **`logger.ts`**: Penulis log terstruktur berformat `JSONL` ke `logs/run-*.jsonl`.
- **`test-sandbox.ts`**: _Regression suite_ keamanan _sandbox_ (12/12 lulus).

## Setup

```bash
cp .env.example .env

# 1. Regression test sandbox (12/12 lulus)
node --import tsx test-sandbox.ts

# 2. Smoke run dengan logging JSONL
node --env-file=.env --import tsx index.ts
```
