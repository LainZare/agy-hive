import { existsSync, watch } from 'node:fs';
import {
  liveStatusDir,
  resolveAppDataDir,
  resolvePowertoolsDataDir,
  sanitizeMemberName,
  workerConversationId
} from './paths.mjs';
import { collectWorkerSnapshots, isPidAlive } from './powertools-reader.mjs';
import {
  appendBoardPost,
  formatActionHighlights,
  formatTelemetryBlock,
  readHiveMeta,
  upsertMembers,
  workerLogPath,
  writeHiveMeta,
  writeWorkerLogMarkdown,
  writeWorkerTranscriptEnd,
  writeWorkerTranscriptProgress,
  writeWorkerTranscriptStart
} from './swarm-writer.mjs';

function trimPreview(text, maxLen = 400) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

function summarizePrompt(prompt, maxLen = 320) {
  const clean = String(prompt || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return '';
  const compact = clean.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  return trimPreview(compact, maxLen);
}

function isMaxStepLimit(snap) {
  if (snap.status !== 'completed') return false;
  if (/reached maximum step limit/i.test(snap.summary || '')) return true;
  return snap.maxSteps > 0 && snap.step >= snap.maxSteps && !snap.summary;
}

export function createSyncEngine({
  appDataDir,
  powertoolsDataDir,
  pollIntervalMs = 1500,
  debounceMs = 150,
  checkPidAlive = isPidAlive,
  logger = null
} = {}) {
  const resolvedAppData = resolveAppDataDir({ appDataDir });
  const resolvedPtData = powertoolsDataDir || resolvePowertoolsDataDir({ appDataDir: resolvedAppData });
  const knownConversations = new Set();

  let timer = null;
  let debounceTimer = null;
  let watcher = null;
  let running = false;

  function log(msg) {
    if (typeof logger === 'function') logger(msg);
  }

  function syncConversation(parentConvId, snapshots) {
    const meta = readHiveMeta(resolvedAppData, parentConvId);
    const existingNames = new Set(Object.values(meta.managedMembers).map((m) => m.name));
    const seenSessionIds = new Set();
    let metaDirty = false;
    let rosterDirty = false;

    for (const snap of snapshots) {
      seenSessionIds.add(snap.sessionId);
      let entry = meta.managedMembers[snap.sessionId];
      if (!entry) {
        const name = sanitizeMemberName(snap.role, snap.sessionId, existingNames);
        existingNames.add(name);
        entry = {
          sessionId: snap.sessionId,
          name,
          workerConvId: workerConversationId(snap.sessionId),
          model: snap.model || '',
          backend: snap.backend || 'api',
          cwd: snap.cwd || '',
          status: snap.status,
          lastStep: -1,
          lastPhase: '',
          dispatchedRunIds: [],
          finishedRunIds: []
        };
        meta.managedMembers[snap.sessionId] = entry;
        metaDirty = true;
        rosterDirty = true;
      }

      if (snap.model && entry.model !== snap.model) {
        entry.model = snap.model;
        metaDirty = true;
        rosterDirty = true;
      }
      if (snap.cwd && entry.cwd !== snap.cwd) {
        entry.cwd = snap.cwd;
        metaDirty = true;
        rosterDirty = true;
      }

      const alreadyDispatched = entry.dispatchedRunIds.includes(snap.runId);
      const alreadyFinished = entry.finishedRunIds.includes(snap.runId);

      // Guard against stale delayed writes overwriting an already-closed terminal run
      if (alreadyFinished) {
        continue;
      }

      if (!alreadyDispatched) {
        const modelInfo = snap.model ? ` [${snap.model}]` : '';
        const permInfo = snap.permission ? ` (${snap.permission})` : '';
        const actionVerb = snap.turnNumber > 1
          ? `Resumed (Turn ${snap.turnNumber})`
          : 'Dispatched';
        const promptPreview = summarizePrompt(snap.prompt, 320);
        const dispatchLines = [
          `@${entry.name} ${actionVerb} external worker${modelInfo}${permInfo} — role: ${snap.role}`
        ];
        if (promptPreview) {
          dispatchLines.push(`Task: ${promptPreview}`);
        }
        appendBoardPost(resolvedAppData, parentConvId, {
          agent: 'coordinator',
          text: dispatchLines.join('\n'),
          timeMs: snap.startedAt
        });
        entry.dispatchedRunIds.push(snap.runId);
        if (snap.status === 'running') {
          writeWorkerTranscriptStart(resolvedAppData, entry.workerConvId, snap);
          entry.lastStep = snap.step;
          entry.lastPhase = snap.phase;
        }
        writeWorkerLogMarkdown(resolvedAppData, parentConvId, entry.name, snap);
        entry.status = snap.status;
        metaDirty = true;
        rosterDirty = true;
      }

      if (snap.status === 'running') {
        if (snap.step !== entry.lastStep || snap.phase !== entry.lastPhase) {
          writeWorkerTranscriptProgress(resolvedAppData, entry.workerConvId, snap);
          writeWorkerLogMarkdown(resolvedAppData, parentConvId, entry.name, snap);
          entry.lastStep = snap.step;
          entry.lastPhase = snap.phase;
          entry.status = 'running';
          metaDirty = true;
        }
      } else {
        // Terminal state: close transcript, refresh full Markdown log, & emit rich summary post
        writeWorkerTranscriptEnd(resolvedAppData, entry.workerConvId, snap);
        const logFile = writeWorkerLogMarkdown(resolvedAppData, parentConvId, entry.name, snap);

        const hitStepLimit = isMaxStepLimit(snap);
        const tag = snap.status === 'failed'
          ? '[failed]'
          : (snap.status === 'aborted' ? '[aborted]' : (hitStepLimit ? '[max-steps]' : '[done]'));
        const turnTag = snap.turnNumber > 1 ? ` (Turn ${snap.turnNumber})` : '';
        const bodyLines = [`@coordinator ${tag} ${snap.role}${turnTag}`];

        if (snap.status === 'failed' && snap.error) {
          bodyLines.push(`Error: ${trimPreview(snap.error, 300)}`);
        } else if (snap.summary) {
          bodyLines.push(trimPreview(snap.summary, 600));
        } else if (snap.pidDead && snap.error) {
          bodyLines.push(snap.error);
        }

        const highlights = formatActionHighlights(snap.steps);
        if (highlights) {
          bodyLines.push(highlights);
        }

        const telemetry = formatTelemetryBlock(snap);
        if (telemetry) {
          bodyLines.push(telemetry);
        }

        bodyLines.push(`Log: ${logFile.replace(/\\/g, '/')}`);

        appendBoardPost(resolvedAppData, parentConvId, {
          agent: entry.name,
          text: bodyLines.join('\n'),
          timeMs: snap.finishedAt || snap.updatedAt || Date.now()
        });

        entry.finishedRunIds.push(snap.runId);
        entry.status = snap.status;
        entry.lastStep = snap.step;
        entry.lastPhase = snap.phase;
        metaDirty = true;
        rosterDirty = true;
      }
    }

    // Self-heal any previously running managed worker whose live-status disappeared
    for (const [sessionId, entry] of Object.entries(meta.managedMembers)) {
      if (!seenSessionIds.has(sessionId) && entry.status === 'running') {
        writeWorkerTranscriptEnd(resolvedAppData, entry.workerConvId, {
          status: 'aborted',
          summary: 'External worker ended (live status removed).'
        });
        entry.status = 'aborted';
        metaDirty = true;
        rosterDirty = true;
      }
    }

    if (rosterDirty || Object.keys(meta.managedMembers).length > 0) {
      upsertMembers(resolvedAppData, parentConvId, Object.values(meta.managedMembers), {
        title: meta.title
      });
    }
    if (metaDirty) {
      writeHiveMeta(resolvedAppData, parentConvId, meta);
    }
  }

  function syncOnce() {
    const snapshots = collectWorkerSnapshots(resolvedPtData, { checkPidAlive });
    const byParent = new Map();
    for (const snap of snapshots) {
      knownConversations.add(snap.parentConversationId);
      const list = byParent.get(snap.parentConversationId) || [];
      list.push(snap);
      byParent.set(snap.parentConversationId, list);
    }

    for (const convId of knownConversations) {
      try {
        syncConversation(convId, byParent.get(convId) || []);
      } catch (err) {
        log(`syncConversation(${convId}) error: ${err?.message || err}`);
      }
    }

    return {
      conversations: [...knownConversations],
      workerCount: snapshots.length,
      activeCount: snapshots.filter((s) => s.status === 'running').length
    };
  }

  function scheduleSync() {
    if (!running) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncOnce();
    }, debounceMs);
  }

  function ensureWatcher() {
    if (watcher || !running) return;
    const dir = liveStatusDir(resolvedPtData);
    if (!existsSync(dir)) return;
    try {
      watcher = watch(dir, { persistent: false }, () => scheduleSync());
      watcher.on('error', () => {
        try { watcher?.close(); } catch {}
        watcher = null;
      });
    } catch {
      watcher = null;
    }
  }

  function start() {
    if (running) return;
    running = true;
    syncOnce();
    ensureWatcher();
    timer = setInterval(() => {
      ensureWatcher();
      syncOnce();
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    running = false;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
  }

  return { syncOnce, start, stop, appDataDir: resolvedAppData, powertoolsDataDir: resolvedPtData };
}
