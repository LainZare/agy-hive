import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  activeContextPath,
  liveStatusDir,
  normalizeConversationId,
  sessionsDir
} from './paths.mjs';

function safeReadJson(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function normalizePath(p) {
  if (typeof p !== 'string') return '';
  const cleaned = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

export function readActiveContext(powertoolsDataDir) {
  const parsed = safeReadJson(activeContextPath(powertoolsDataDir));
  if (!parsed) return null;
  const windows = Array.isArray(parsed.windows)
    ? parsed.windows
        .filter((w) => w && typeof w === 'object')
        .map((w) => ({
          conversationId: normalizeConversationId(w.conversationId),
          focused: Boolean(w.focused),
          cwd: typeof w.cwd === 'string' ? w.cwd.trim() : '',
          updatedAt: Number(w.updatedAt) || 0
        }))
        .filter((w) => w.conversationId)
    : [];
  return {
    activeConversationId: normalizeConversationId(parsed.activeConversationId),
    runningConversationIds: Array.isArray(parsed.runningConversationIds)
      ? parsed.runningConversationIds.map(normalizeConversationId).filter(Boolean)
      : [],
    windows,
    updatedAt: Number(parsed.updatedAt) || 0
  };
}

export function readLiveStatusFiles(powertoolsDataDir) {
  const dir = liveStatusDir(powertoolsDataDir);
  if (!existsSync(dir)) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const records = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const parsed = safeReadJson(join(dir, entry.name));
    if (!parsed) continue;
    const record = parsed.record && typeof parsed.record === 'object' ? parsed.record : null;
    if (!record || typeof record.sessionId !== 'string' || !record.sessionId.trim()) continue;
    records.push({
      fileUpdatedAt: Number(parsed.updatedAt) || 0,
      record
    });
  }
  return records;
}

export function readSessionFile(powertoolsDataDir, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
  if (/[/\\]|\.\./.test(sessionId)) return null;
  return safeReadJson(join(sessionsDir(powertoolsDataDir), `${sessionId}.json`));
}

function inferParentFromContext(record, activeContext) {
  if (!activeContext) return '';
  const recCwd = normalizePath(record.cwd);
  if (recCwd && activeContext.windows.length > 0) {
    const matched = activeContext.windows
      .filter((w) => {
        const wCwd = normalizePath(w.cwd);
        return wCwd && (recCwd === wCwd || recCwd.startsWith(`${wCwd}/`) || wCwd.startsWith(`${recCwd}/`));
      })
      .sort((a, b) => Number(b.focused) - Number(a.focused) || b.updatedAt - a.updatedAt);
    if (matched.length > 0) return matched[0].conversationId;
  }
  if (activeContext.runningConversationIds.length === 1) {
    return activeContext.runningConversationIds[0];
  }
  return activeContext.activeConversationId || '';
}

function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const inputTokens = Number(u.inputTokens ?? u.promptTokens ?? u.input_tokens) || 0;
  const outputTokens = Number(u.outputTokens ?? u.completionTokens ?? u.output_tokens) || 0;
  const cachedTokens = Number(u.cachedTokens ?? u.cachedInputTokens ?? u.cacheReadInputTokens) || 0;
  const totalTokens = Number(u.totalTokens ?? u.total_tokens) || (inputTokens + outputTokens);
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return null;
  return { inputTokens, outputTokens, cachedTokens, totalTokens };
}

function normalizeTouchedFiles(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === 'object' && typeof item.path === 'string' && item.path.trim())
    .map((item) => ({
      path: item.path.trim(),
      added: Number(item.added) || 0,
      removed: Number(item.removed) || 0,
      action: typeof item.action === 'string' ? item.action : ''
    }));
}

function normalizeStatus(rawStatus) {
  const s = String(rawStatus || '').toLowerCase().trim();
  if (s === 'running' || s === 'starting' || s === 'queued' || s === 'in_progress') return 'running';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'aborted' || s === 'cancelled' || s === 'canceled' || s === 'stopped') return 'aborted';
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'finished') return 'completed';
  return s || 'completed';
}

function normalizeToolCall(tc) {
  if (!tc || typeof tc !== 'object') return null;
  return {
    name: String(tc.name || 'tool').trim(),
    summary: String(tc.summary || '').trim(),
    path: String(tc.path || tc.args?.path || '').trim(),
    ok: tc.ok !== false && tc.status !== 'failed' && tc.status !== 'error',
    added: Number(tc.added) || 0,
    removed: Number(tc.removed) || 0
  };
}

function normalizeStep(step) {
  if (!step || typeof step !== 'object') return null;
  const toolCalls = Array.isArray(step.toolCalls)
    ? step.toolCalls.map(normalizeToolCall).filter(Boolean)
    : [];
  return {
    index: Number(step.index) || 0,
    startedAt: Number(step.startedAt) || 0,
    text: String(step.text || '').trim(),
    toolCalls
  };
}

function normalizeTurn(turn, idx) {
  if (!turn || typeof turn !== 'object') return null;
  return {
    number: idx + 1,
    id: String(turn.id || ''),
    runId: String(turn.runId || ''),
    prompt: String(turn.prompt || '').trim(),
    startedAt: Number(turn.startedAt) || 0,
    finishedAt: turn.finishedAt ?? null,
    durationMs: Number(turn.durationMs) || 0,
    status: String(turn.status || '').trim(),
    error: String(turn.error || '').trim(),
    finalText: String(turn.finalText || turn.reply || turn.summary || '').trim(),
    steps: Array.isArray(turn.steps) ? turn.steps.map(normalizeStep).filter(Boolean) : [],
    touchedFiles: normalizeTouchedFiles(turn.touchedFiles)
  };
}

/**
 * Collect normalized snapshots of all external workers from live-status/*.json,
 * enriched defensively with sessions/<sessionId>.json when available.
 */
export function collectWorkerSnapshots(powertoolsDataDir, { checkPidAlive = isPidAlive } = {}) {
  const activeContext = readActiveContext(powertoolsDataDir);
  const liveFiles = readLiveStatusFiles(powertoolsDataDir);
  const snapshots = [];

  for (const { fileUpdatedAt, record } of liveFiles) {
    const session = readSessionFile(powertoolsDataDir, record.sessionId);
    const rawStatus = normalizeStatus(record.status || session?.status);
    const pid = Number.isInteger(record.pid) ? record.pid : 0;
    const pidDead = rawStatus === 'running' && pid > 0 && !checkPidAlive(pid);
    const effectiveStatus = pidDead ? 'aborted' : rawStatus;

    const explicitParent = normalizeConversationId(record.parentConversationId)
      || normalizeConversationId(session?.parentConversationId);
    const parentConversationId = explicitParent
      || (effectiveStatus === 'running' ? inferParentFromContext(record, activeContext) : '');

    if (!parentConversationId) continue;

    const turns = Array.isArray(session?.turns)
      ? session.turns.map((t, i) => normalizeTurn(t, i)).filter(Boolean)
      : [];
    const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    const turnNumber = lastTurn ? lastTurn.number : 1;
    const prompt = String(lastTurn?.prompt || record.prompt || '').trim();
    const finalText = String(
      lastTurn?.finalText
      || record.finalText
      || record.summary
      || session?.summary
      || ''
    ).trim();
    const error = String(
      record.error
      || session?.error
      || lastTurn?.error
      || (pidDead ? `Worker process (pid ${pid}) exited unexpectedly` : '')
    ).trim();

    const touchedFiles = normalizeTouchedFiles(
      (Array.isArray(record.touchedFiles) && record.touchedFiles.length > 0)
        ? record.touchedFiles
        : ((lastTurn?.touchedFiles?.length > 0) ? lastTurn.touchedFiles : session?.touchedFiles)
    );

    const totalAdded = Number.isFinite(record.totalAdded)
      ? record.totalAdded
      : (Number.isFinite(session?.totalAdded) ? session.totalAdded : touchedFiles.reduce((a, f) => a + f.added, 0));
    const totalRemoved = Number.isFinite(record.totalRemoved)
      ? record.totalRemoved
      : (Number.isFinite(session?.totalRemoved) ? session.totalRemoved : touchedFiles.reduce((a, f) => a + f.removed, 0));

    const speedTps = Number(record.speedTps ?? session?.speedTps) || 0;
    const contextWindow = Number(record.contextWindow ?? session?.contextWindow) || 0;
    const usage = normalizeUsage(record.usage) || normalizeUsage(session?.usage);
    const turnStartedAt = lastTurn?.startedAt || Number(record.startedAt ?? session?.startedAt) || fileUpdatedAt || Date.now();
    const turnFinishedAt = lastTurn?.finishedAt ?? record.finishedAt ?? session?.finishedAt
      ?? (effectiveStatus !== 'running' ? (Number(record.updatedAt) || Date.now()) : null);
    const turnDurationMs = lastTurn?.durationMs || Number(record.durationMs ?? session?.durationMs) || 0;

    snapshots.push({
      sessionId: record.sessionId.trim(),
      runId: String(record.runId || lastTurn?.runId || `${record.sessionId}:${turnStartedAt}`),
      parentConversationId,
      role: String(record.role || session?.role || 'External Worker').trim(),
      backend: String(record.backend || session?.backend || 'api').trim(),
      providerName: String(record.providerName || session?.providerName || '').trim(),
      model: String(record.model || session?.model || record.target || '').trim(),
      target: String(record.target || session?.target || '').trim(),
      cwd: String(record.cwd || session?.cwd || '').trim(),
      permission: String(record.permission || session?.permission || 'read-only').trim(),
      status: effectiveStatus,
      pidDead,
      phase: String(record.phase || session?.phase || effectiveStatus).trim(),
      step: Number(record.step ?? session?.step) || 0,
      maxSteps: Number(record.maxSteps ?? session?.maxSteps) || 0,
      turnNumber,
      prompt,
      steps: lastTurn?.steps || [],
      turns,
      startedAt: turnStartedAt,
      updatedAt: Number(record.updatedAt ?? session?.updatedAt) || fileUpdatedAt || Date.now(),
      finishedAt: turnFinishedAt,
      durationMs: turnDurationMs,
      usage,
      contextWindow,
      speedTps,
      touchedFiles,
      totalAdded,
      totalRemoved,
      summary: finalText,
      error
    });
  }

  snapshots.sort((a, b) => a.startedAt - b.startedAt || a.sessionId.localeCompare(b.sessionId));
  return snapshots;
}
