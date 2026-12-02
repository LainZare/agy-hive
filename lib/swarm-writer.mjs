import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { hiveMetaPath, swarmDir, transcriptPath } from './paths.mjs';

function ensureDir(dirPath) {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

export function atomicWriteJson(filePath, data) {
  ensureDir(dirname(filePath));
  const payload = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, payload, 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    try { unlinkSync(tmpPath); } catch {}
    writeFileSync(filePath, payload, 'utf8');
  }
}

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

export function formatBoardTime(ms = Date.now()) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDuration(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num < 1000) return `${Math.round(num)}ms`;
  const sec = num / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

export function formatTokens(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(Math.round(num));
}

export function formatTelemetryBlock(snapshot) {
  const parts = [];
  if (snapshot.model) {
    const label = snapshot.backend === 'codex' ? `${snapshot.model} (codex)` : snapshot.model;
    parts.push(`model=${label}`);
  }
  const dur = formatDuration(snapshot.durationMs || (snapshot.finishedAt && snapshot.startedAt ? snapshot.finishedAt - snapshot.startedAt : 0));
  if (dur) parts.push(`duration=${dur}`);
  if (snapshot.usage && snapshot.usage.totalTokens > 0) {
    let tokStr = `tokens=${formatTokens(snapshot.usage.totalTokens)} (in ${formatTokens(snapshot.usage.inputTokens)}, out ${formatTokens(snapshot.usage.outputTokens)})`;
    if (snapshot.contextWindow > 0 && snapshot.usage.inputTokens > 0) {
      const pct = Math.min(100, Math.round((snapshot.usage.inputTokens / snapshot.contextWindow) * 100));
      tokStr += `, ctx ${pct}%`;
    }
    parts.push(tokStr);
  }
  if (snapshot.speedTps > 0) {
    parts.push(`speed=${snapshot.speedTps.toFixed(1)} tok/s`);
  }
  if (snapshot.step > 0) {
    parts.push(`steps=${snapshot.step}`);
  }

  const lines = [];
  if (parts.length > 0) {
    lines.push(`Telemetry: ${parts.join(' | ')}`);
  }
  if (Array.isArray(snapshot.touchedFiles) && snapshot.touchedFiles.length > 0) {
    const shown = snapshot.touchedFiles.slice(0, 6).map((f) => {
      const diff = (f.added || f.removed) ? ` (+${f.added}/-${f.removed})` : '';
      return `\`${f.path}\`${diff}`;
    });
    const extra = snapshot.touchedFiles.length > 6 ? ` (+${snapshot.touchedFiles.length - 6} more)` : '';
    lines.push(`Files (${snapshot.touchedFiles.length}, +${snapshot.totalAdded}/-${snapshot.totalRemoved}): ${shown.join(', ')}${extra}`);
  }
  return lines.join('\n');
}

export function formatActionHighlights(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return '';
  const counts = { read: 0, write: 0, run: 0, search: 0, other: 0 };
  const notes = [];
  for (const st of steps) {
    if (st.text) {
      const oneLine = st.text.replace(/\s+/g, ' ').trim();
      if (oneLine) notes.push(oneLine);
    }
    for (const tc of (st.toolCalls || [])) {
      const n = String(tc.name || '').toLowerCase();
      if (n.includes('read') || n.includes('list') || n.includes('view')) counts.read += 1;
      else if (n.includes('write') || n.includes('edit') || n.includes('patch') || n.includes('create')) counts.write += 1;
      else if (n.includes('run') || n.includes('exec') || n.includes('bash') || n.includes('shell') || n.includes('command')) counts.run += 1;
      else if (n.includes('search') || n.includes('grep') || n.includes('find') || n.includes('glob')) counts.search += 1;
      else counts.other += 1;
    }
  }
  const toolParts = [];
  if (counts.read > 0) toolParts.push(`read x${counts.read}`);
  if (counts.search > 0) toolParts.push(`search x${counts.search}`);
  if (counts.write > 0) toolParts.push(`edit x${counts.write}`);
  if (counts.run > 0) toolParts.push(`cmd x${counts.run}`);
  if (counts.other > 0) toolParts.push(`other x${counts.other}`);

  const lines = [];
  if (toolParts.length > 0) {
    lines.push(`Actions: ${toolParts.join(', ')}`);
  }
  if (notes.length > 0) {
    const lastNote = notes[notes.length - 1];
    const trimmed = lastNote.length > 220 ? `${lastNote.slice(0, 217)}...` : lastNote;
    lines.push(`Latest note: ${trimmed}`);
  }
  return lines.join('\n');
}

export function workerLogPath(appDataDir, parentConvId, memberName) {
  return join(swarmDir(appDataDir, parentConvId), 'logs', `${memberName}.md`);
}

export function writeWorkerLogMarkdown(appDataDir, parentConvId, memberName, snapshot) {
  const filePath = workerLogPath(appDataDir, parentConvId, memberName);
  ensureDir(dirname(filePath));

  const lines = [
    `# External Worker: ${memberName} (${snapshot.role})`,
    '',
    `- **Session ID**: \`${snapshot.sessionId}\``,
    `- **Backend / Model**: \`${snapshot.backend}\` / \`${snapshot.model || 'default'}\``,
    `- **Permission**: \`${snapshot.permission}\``,
    `- **Status**: \`${snapshot.status}\` (step ${snapshot.step}${snapshot.maxSteps ? `/${snapshot.maxSteps}` : ''})`,
    ...(snapshot.cwd ? [`- **Workspace**: \`${snapshot.cwd}\``] : []),
    ''
  ];

  const telemetry = formatTelemetryBlock(snapshot);
  if (telemetry) {
    lines.push('## Telemetry & Files', '', telemetry, '');
  }

  const turnsToRender = (Array.isArray(snapshot.turns) && snapshot.turns.length > 0)
    ? snapshot.turns
    : [{
        number: snapshot.turnNumber || 1,
        prompt: snapshot.prompt || '',
        startedAt: snapshot.startedAt,
        status: snapshot.status,
        steps: snapshot.steps || [],
        finalText: snapshot.summary || '',
        error: snapshot.error || ''
      }];

  for (const turn of turnsToRender) {
    lines.push(`## Turn ${turn.number} (${formatBoardTime(turn.startedAt || snapshot.startedAt)})`, '');
    if (turn.prompt) {
      lines.push('### Task Prompt', '', turn.prompt, '');
    }
    if (Array.isArray(turn.steps) && turn.steps.length > 0) {
      lines.push('### Steps', '');
      for (const st of turn.steps) {
        const header = `- **Step ${st.index || '?'}**${st.text ? `: ${st.text.replace(/\s+/g, ' ').trim()}` : ''}`;
        lines.push(header);
        for (const tc of (st.toolCalls || [])) {
          const badge = tc.ok ? 'ok' : 'err';
          const diff = (tc.added || tc.removed) ? ` (+${tc.added}/-${tc.removed})` : '';
          const detail = tc.summary || tc.path || '';
          lines.push(`  - \`${tc.name}\` [${badge}] ${detail}${diff}`.trimEnd());
        }
      }
      lines.push('');
    }
    if (turn.error) {
      lines.push('### Error', '', turn.error, '');
    }
    if (turn.finalText) {
      lines.push('### Result', '', turn.finalText, '');
    }
  }

  writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
  return filePath;
}

export function readHiveMeta(appDataDir, parentConvId) {
  const parsed = safeReadJson(hiveMetaPath(appDataDir, parentConvId));
  if (!parsed) {
    return {
      version: 1,
      ownsPlan: false,
      title: '',
      managedMembers: {}
    };
  }
  return {
    version: 1,
    ownsPlan: Boolean(parsed.ownsPlan),
    title: typeof parsed.title === 'string' ? parsed.title : '',
    managedMembers: (parsed.managedMembers && typeof parsed.managedMembers === 'object' && !Array.isArray(parsed.managedMembers))
      ? parsed.managedMembers
      : {}
  };
}

export function writeHiveMeta(appDataDir, parentConvId, meta) {
  atomicWriteJson(hiveMetaPath(appDataDir, parentConvId), {
    version: 1,
    ownsPlan: Boolean(meta.ownsPlan),
    title: typeof meta.title === 'string' ? meta.title : '',
    managedMembers: meta.managedMembers || {}
  });
}

export function readBoardHeadSeq(appDataDir, parentConvId) {
  const boardPath = join(swarmDir(appDataDir, parentConvId), 'board.jsonl');
  if (!existsSync(boardPath)) return 0;
  try {
    const raw = readFileSync(boardPath, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    let maxSeq = 0;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 20); i--) {
      try {
        const msg = JSON.parse(lines[i]);
        if (Number.isFinite(msg?.seq) && msg.seq > maxSeq) {
          maxSeq = msg.seq;
        }
      } catch {}
    }
    return maxSeq || lines.length;
  } catch {
    return 0;
  }
}

export function appendBoardPost(appDataDir, parentConvId, { agent, text, timeMs = Date.now() }) {
  const dir = swarmDir(appDataDir, parentConvId);
  ensureDir(dir);
  const boardPath = join(dir, 'board.jsonl');
  const nextSeq = readBoardHeadSeq(appDataDir, parentConvId) + 1;
  const entry = {
    seq: nextSeq,
    agent: String(agent || 'coordinator'),
    text: String(text || '').trim(),
    time: formatBoardTime(timeMs)
  };
  appendFileSync(boardPath, JSON.stringify(entry) + '\n', 'utf8');
  return nextSeq;
}

/**
 * Soft-merge managed external workers into members.json without clobbering
 * any native /swarm members.
 */
export function upsertMembers(appDataDir, parentConvId, managedEntries, { title = '' } = {}) {
  const dir = swarmDir(appDataDir, parentConvId);
  ensureDir(dir);
  const membersPath = join(dir, 'members.json');
  const existing = safeReadJson(membersPath);
  const existingMembers = (existing?.members && typeof existing.members === 'object' && !Array.isArray(existing.members))
    ? { ...existing.members }
    : {};

  if (!existingMembers.coordinator) {
    existingMembers.coordinator = {
      conversation_id: parentConvId,
      model: '',
      role: 'coordinator',
      wake_mode: 'working',
      wait_since: 0,
      last_read_seq: readBoardHeadSeq(appDataDir, parentConvId),
      last_nudged_seq: 0,
      last_park_blocked_seq: 0,
      killed: false
    };
  }

  const headSeq = readBoardHeadSeq(appDataDir, parentConvId);
  for (const item of managedEntries) {
    const prev = existingMembers[item.name] || {};
    const isRunning = item.status === 'running';
    existingMembers[item.name] = {
      conversation_id: item.workerConvId,
      model: item.model || prev.model || '',
      role: 'worker',
      wake_mode: isRunning ? 'working' : 'mentions',
      wait_since: isRunning ? 0 : (prev.wait_since || Math.floor(Date.now() / 1000)),
      last_read_seq: headSeq,
      last_nudged_seq: 0,
      last_park_blocked_seq: 0,
      killed: false,
      local: false,
      owner_label: item.backend === 'codex' ? 'powertools-codex' : 'powertools',
      workspace_mode: 'inherit',
      ...(item.cwd ? { workspace: item.cwd } : {})
    };
  }

  const resolvedTitle = title || existing?.title || 'Hive External Swarm';
  const nextDoc = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    title: resolvedTitle,
    members: existingMembers
  };
  atomicWriteJson(membersPath, nextDoc);
  return nextDoc;
}

function readTranscriptState(filePath) {
  if (!existsSync(filePath)) {
    return { nextStepIndex: 0, lastType: '', lastIdle: true };
  }
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    let maxIdx = -1;
    let last = null;
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (Number.isFinite(obj?.step_index) && obj.step_index > maxIdx) {
          maxIdx = obj.step_index;
        }
        last = obj;
      } catch {}
    }
    const lastType = String(last?.type || '');
    const lastCalls = Array.isArray(last?.tool_calls) ? last.tool_calls : [];
    const lastIdle = lastType === 'PLANNER_RESPONSE' && lastCalls.length === 0;
    return {
      nextStepIndex: Math.max(lines.length, maxIdx + 1),
      lastType,
      lastIdle
    };
  } catch {
    return { nextStepIndex: 0, lastType: '', lastIdle: true };
  }
}

function appendTranscriptSteps(appDataDir, workerConvId, steps) {
  const filePath = transcriptPath(appDataDir, workerConvId);
  ensureDir(dirname(filePath));
  const state = readTranscriptState(filePath);
  let idx = state.nextStepIndex;
  const lines = steps.map((step) => {
    const record = { ...step, step_index: idx };
    idx += 1;
    return JSON.stringify(record);
  });
  appendFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function describePhase(snapshot) {
  const stepPart = snapshot.step > 0
    ? (snapshot.maxSteps > 0 ? `Step ${snapshot.step}/${snapshot.maxSteps}` : `Step ${snapshot.step}`)
    : 'Starting';
  const phase = snapshot.phase && snapshot.phase !== 'running' ? snapshot.phase : 'working';
  return `${stepPart}: ${phase}`;
}

export function writeWorkerTranscriptStart(appDataDir, workerConvId, snapshot) {
  const heading = describePhase(snapshot);
  appendTranscriptSteps(appDataDir, workerConvId, [
    {
      type: 'USER_INPUT',
      content: `External worker (${snapshot.role}) started via agy-powertools.`
    },
    {
      type: 'PLANNER_RESPONSE',
      thinking: `## ${heading}\nRunning via ${snapshot.backend} (${snapshot.model || 'default'}).`,
      tool_calls: [
        {
          name: 'external_worker',
          arguments: {
            phase: snapshot.phase || 'running',
            step: snapshot.step || 0,
            model: snapshot.model || ''
          }
        }
      ]
    }
  ]);
}

export function writeWorkerTranscriptProgress(appDataDir, workerConvId, snapshot) {
  const heading = describePhase(snapshot);
  appendTranscriptSteps(appDataDir, workerConvId, [
    {
      type: 'PLANNER_RESPONSE',
      thinking: `## ${heading}\nModel: ${snapshot.model || 'default'}`,
      tool_calls: [
        {
          name: 'external_worker',
          arguments: {
            phase: snapshot.phase || 'running',
            step: snapshot.step || 0
          }
        }
      ]
    }
  ]);
}

/**
 * Close a worker turn in strict compliance with swarm_board/main.mjs:
 * - Only write ERROR_MESSAGE when status === 'failed'.
 * - Normal completion, abort, cancel, or stale self-heal MUST end with
 *   PLANNER_RESPONSE and tool_calls: [] so turnEnded() returns true (waiting).
 */
export function writeWorkerTranscriptEnd(appDataDir, workerConvId, snapshot) {
  const filePath = transcriptPath(appDataDir, workerConvId);
  const state = readTranscriptState(filePath);
  if (snapshot.status === 'failed') {
    if (state.lastType === 'ERROR_MESSAGE') return;
    appendTranscriptSteps(appDataDir, workerConvId, [
      {
        type: 'ERROR_MESSAGE',
        status: 'ERROR',
        error: snapshot.error || 'External worker failed'
      }
    ]);
    return;
  }
  if (state.lastIdle && state.nextStepIndex > 0) return;
  const content = snapshot.summary
    || (snapshot.status === 'aborted' ? 'External worker stopped.' : 'External worker completed.');
  appendTranscriptSteps(appDataDir, workerConvId, [
    {
      type: 'PLANNER_RESPONSE',
      content,
      tool_calls: []
    }
  ]);
}

export function writePlan(appDataDir, parentConvId, plan, { title = '', force = false } = {}) {
  const dir = swarmDir(appDataDir, parentConvId);
  ensureDir(dir);
  const meta = readHiveMeta(appDataDir, parentConvId);
  const planPath = join(dir, 'plan.json');
  if (existsSync(planPath) && !meta.ownsPlan && !force) {
    return {
      written: false,
      reason: 'An existing plan.json belongs to another swarm (likely native /swarm). Pass force: true to overwrite.'
    };
  }
  atomicWriteJson(planPath, plan);
  meta.ownsPlan = true;
  if (title) meta.title = title;
  writeHiveMeta(appDataDir, parentConvId, meta);

  if (title) {
    const membersPath = join(dir, 'members.json');
    const existing = safeReadJson(membersPath);
    if (existing && typeof existing === 'object') {
      existing.title = title;
      atomicWriteJson(membersPath, existing);
    }
  }
  return { written: true, path: planPath };
}

/**
 * Remove only Hive-managed external workers from a conversation's Swarm board.
 * Preserves any native /swarm members untouched.
 */
export function clearHiveConversation(appDataDir, parentConvId) {
  const dir = swarmDir(appDataDir, parentConvId);
  const meta = readHiveMeta(appDataDir, parentConvId);
  const managedNames = new Set(Object.values(meta.managedMembers).map((m) => m.name));
  const membersPath = join(dir, 'members.json');
  const existing = safeReadJson(membersPath);
  let removedMembers = 0;
  let preservedNativeMembers = 0;

  if (existing?.members && typeof existing.members === 'object') {
    const nextMembers = {};
    for (const [name, member] of Object.entries(existing.members)) {
      if (managedNames.has(name)) {
        removedMembers += 1;
        continue;
      }
      nextMembers[name] = member;
      if (name !== 'coordinator') preservedNativeMembers += 1;
    }

    if (preservedNativeMembers === 0) {
      // No native workers exist: clean up swarm files owned by Hive
      for (const file of ['members.json', 'board.jsonl']) {
        try { unlinkSync(join(dir, file)); } catch {}
      }
      if (meta.ownsPlan) {
        try { unlinkSync(join(dir, 'plan.json')); } catch {}
      }
    } else {
      atomicWriteJson(membersPath, { ...existing, members: nextMembers });
    }
  }

  try { unlinkSync(hiveMetaPath(appDataDir, parentConvId)); } catch {}
  return { removedMembers, preservedNativeMembers };
}
