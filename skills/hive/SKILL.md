---
name: hive
description: >-
  Orchestrate agy-powertools external subagents (Direct-API and Native Codex)
  in parallel or long-running background mode while automatically projecting
  live progress, roster state, and telemetry onto the official Antigravity
  Swarm board. Use when the user invokes /hive or asks to run a Powertools
  external worker swarm.
---

# Hive — Powertools External Swarm Orchestration

Hive combines **agy-powertools** (`agy-powertools_external`) as the execution engine with the **official Antigravity Swarm board** (`[Swarm](sidecar://swarm/swarm_board/)`) as the live visual dashboard.

The background `Hive Bridge` sidecar automatically watches `agy-powertools` external worker state on disk and projects every worker (active, completed, or failed) onto the current conversation's Swarm board — including soft-merging safely if a native `/swarm` is also active.

## Prerequisites

Before dispatching workers, verify that both prerequisite plugins are active:
1. Call `hive_bridge::hive_status` (passing the current `conversationId`) **or** `agy-powertools_external::external_list_workers`.
2. If `agy-powertools` is disabled or its external subagent toggle is off, guide the user to enable it via [Agy Powertools](customization://agy-powertools) and Powertools Settings.
3. If the official `Swarm` plugin is disabled, remind the user to keep [Swarm](customization://swarm) enabled so the side pane can render.
4. Surface the live board link in chat: `[Swarm](sidecar://swarm/swarm_board/)`.

## Workflow

### 1. Plan & Set Swarm Overview (Optional for Multi-Worker Tasks)
For multi-worker tasks, call `hive_bridge::hive_plan` with:
- `conversationId`: current Antigravity Conversation ID
- `title`: short 4-8 word board title
- `goalTitle` / `goalLine`: concise goal shown in the Swarm Overview
- `tasks`: map of worker roster names to short task summaries
- `threads`: 1-6 outcome-grouped work threads

> Note: `hive_plan` will never overwrite an existing native `/swarm` `plan.json` unless `force: true` is explicitly passed.

### 2. Dispatch External Workers via `agy-powertools_external`
Use `agy-powertools_external::external_worker_run` directly (follow the `external-subagent` skill contract for exact model slugs and permissions):
- **Single long-running worker**: call `external_worker_run` normally; if it returns `stillRunning: true`, resume waiting with `external_worker_run({ sessionId, waitOnly: true })` without restarting the worker.
- **Parallel fan-out (Swarm mode)**: launch independent workers with `async: true` and distinct `role` names (e.g. `backend-fixer`, `test-writer`, `auditor`), then await each `sessionId` with `waitOnly: true` until all finish.
- **Scope & permissions**: keep read-only research workers at `permission: "read-only"`, and grant `workspace-write` only to workers that need to edit files. Avoid assigning two `workspace-write` workers to edit the same files concurrently.

### 3. Live Board & Telemetry (Automatic)
You do **not** need to manually post status updates to the Swarm board:
- When a worker starts, `Hive Bridge` adds it to `members.json`, posts a `coordinator` dispatch message on `board.jsonl`, and streams live phase/step updates to its transcript.
- When a worker finishes, `Hive Bridge` closes its turn cleanly (`waiting` on success/abort, `error` only on real failure) and posts a `[done]` (or `[failed]`) summary on `board.jsonl` with model, duration, token usage, context %, `tok/s`, and `touchedFiles` diff stats.

### 4. Cleanup (Optional)
If the user wants to clear Hive's projected external workers from the current conversation's board, call `hive_bridge::hive_clear({ conversationId })`. Any native `/swarm` members in the same conversation are preserved untouched.
