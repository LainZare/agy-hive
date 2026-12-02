# agy-hive (`hive`)

A lightweight Antigravity plugin that bridges **`agy-powertools` external subagents** (Direct-API & Native Codex) onto the **official Antigravity Swarm board** — with zero frontend code duplication and zero npm dependencies.

## Architecture

```text
User (/hive or any external_worker_run call)
  │
  ▼
agy-powertools_external (Direct-API / Native Codex background workers)
  │  writes live-status/*.json & sessions/*.json
  ▼
Hive Bridge headless sidecar (read-only watcher, zero internal imports)
  │  soft-merges members.json, board.jsonl, plan.json & worker transcripts
  ▼
Official Antigravity Swarm sidecar ([Swarm](sidecar://swarm/swarm_board/))
```

### Key Properties
- **Zero frontend code**: Reuses the official built-in `Swarm` sidecar (`Overview`, `Board`, `Members`, `Hive` graph & GIF export).
- **Decoupled read-only bridge**: Never imports `agy-powertools` internal modules; defensively parses disk JSON files only.
- **Safe soft-merge**: Preserves any native `/swarm` members in `members.json`, appends monotonically to `board.jsonl`, and never clobbers a native `plan.json` unless `force: true`.
- **State-machine aligned**: Strictly follows `swarm_board/main.mjs` (`turnEnded` / `statusOf`) and auto-heals dead PIDs or removed `live-status` files so workers never falsely trigger `stuck` or `error` badges.
- **Rich Board telemetry**: Automatically posts `[done]` / `[failed]` summaries on `board.jsonl` with model, duration, token usage, context %, `tok/s`, and `touchedFiles` diff counts.
- **Minimal auxiliary MCP (`hive_bridge`)**: Exposes `hive_status`, `hive_plan`, and `hive_clear`.

## Prerequisites

1. **[agy-powertools](https://github.com/)** installed and enabled, with External Subagents turned on in Powertools Settings.
2. **Official built-in `Swarm` plugin** kept enabled (it hosts the `sidecar://swarm/swarm_board/` UI).

## Installation

Clone this repository directly into your Antigravity plugins directory as `hive` (avoid symlinks/junctions, as Antigravity's plugin scanner may ignore symlinked plugin directories):

```bash
# Linux / macOS
git clone https://github.com/LainZare/agy-hive.git "$HOME/.gemini/config/plugins/hive"
```

```powershell
# Windows (PowerShell)
git clone https://github.com/LainZare/agy-hive.git "$env:USERPROFILE\.gemini\config\plugins\hive"
```

> **Linux Server / Remote SSH Note**: Ensure `node` (>= 18) is available on the default `PATH` used by the Antigravity Language Server. No `npm install` step is needed (zero external dependencies).

## Development & Tests

Requires Node.js >= 18 (zero external dependencies):

```bash
npm test
```
