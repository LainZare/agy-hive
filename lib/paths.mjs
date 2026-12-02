import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function extractParentBeforeSegment(rawPath, segmentName) {
  let cur = resolve(rawPath);
  const target = segmentName.toLowerCase();
  while (cur && cur !== dirname(cur)) {
    if (basename(cur).toLowerCase() === target) {
      return dirname(cur);
    }
    cur = dirname(cur);
  }
  return '';
}

export function resolveAppDataDir({ env = process.env, home = homedir(), appDataDir = '' } = {}) {
  const explicit = typeof appDataDir === 'string' ? appDataDir.trim() : '';
  if (explicit) return resolve(explicit);
  const directAppData = typeof env?.ANTIGRAVITY_APP_DATA_DIR === 'string' ? env.ANTIGRAVITY_APP_DATA_DIR.trim() : '';
  if (directAppData) return resolve(directAppData);
  const execDataDir = typeof env?.ANTIGRAVITY_EXECUTABLE_DATA_DIR === 'string'
    ? env.ANTIGRAVITY_EXECUTABLE_DATA_DIR.trim()
    : '';
  if (execDataDir) {
    const fromSidecar = extractParentBeforeSegment(execDataDir, 'sidecar_data');
    if (fromSidecar) return fromSidecar;
    return resolve(execDataDir);
  }
  if (typeof env?.PLUGIN_DATA === 'string' && env.PLUGIN_DATA.trim()) {
    const fromPlugin = extractParentBeforeSegment(env.PLUGIN_DATA.trim(), 'plugin_data');
    if (fromPlugin) return fromPlugin;
  }
  return join(home, '.gemini', 'antigravity');
}

export function resolvePowertoolsDataDir({ appDataDir, env = process.env, home = homedir() } = {}) {
  const fromEnv = typeof env?.AGY_POWERTOOLS_DATA_DIR === 'string' ? env.AGY_POWERTOOLS_DATA_DIR.trim() : '';
  if (fromEnv) return resolve(fromEnv);
  const appData = resolveAppDataDir({ env, home, appDataDir });
  return join(appData, 'plugin_data', 'agy-powertools');
}

export function resolveHiveDataDir({ appDataDir, env = process.env, home = homedir() } = {}) {
  const fromEnv = typeof env?.HIVE_DATA_DIR === 'string' ? env.HIVE_DATA_DIR.trim() : '';
  if (fromEnv) return resolve(fromEnv);
  const appData = resolveAppDataDir({ env, home, appDataDir });
  return join(appData, 'plugin_data', 'hive');
}

export function externalWorkersDir(powertoolsDataDir) {
  return join(powertoolsDataDir, 'external-workers');
}

export function liveStatusDir(powertoolsDataDir) {
  return join(externalWorkersDir(powertoolsDataDir), 'live-status');
}

export function sessionsDir(powertoolsDataDir) {
  return join(externalWorkersDir(powertoolsDataDir), 'sessions');
}

export function activeContextPath(powertoolsDataDir) {
  return join(externalWorkersDir(powertoolsDataDir), 'active-context.json');
}

export function swarmDir(appDataDir, conversationId) {
  return join(appDataDir, 'brain', conversationId, '.system_generated', 'swarm');
}

export function transcriptPath(appDataDir, conversationId) {
  return join(appDataDir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

export function hiveMetaPath(appDataDir, conversationId) {
  return join(swarmDir(appDataDir, conversationId), '.hive-bridge-meta.json');
}

export function normalizeConversationId(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  return SAFE_ID_RE.test(clean) ? clean : '';
}

/**
 * Deterministic UUIDv4-formatted conversation ID for an external Powertools worker.
 * Always passes swarm_board's ID_RE and never collides with real Antigravity conversations.
 */
export function workerConversationId(sessionId) {
  const hex = createHash('sha256')
    .update(`hive-external-worker:${String(sessionId || '')}`)
    .digest('hex');
  const part1 = hex.slice(0, 8);
  const part2 = hex.slice(8, 12);
  const part3 = '4' + hex.slice(13, 16);
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  const part4 = variant + hex.slice(18, 20);
  const part5 = hex.slice(20, 32);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

/**
 * Derive a Swarm-compliant member roster name (lowercase a-z0-9-_, <= 24 chars,
 * never 'all', 'coordinator', or 'coordinator-*').
 */
export function sanitizeMemberName(role, sessionId, existingNames = new Set()) {
  const suffix = createHash('sha1').update(String(sessionId || '')).digest('hex').slice(0, 4);
  let base = String(role || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!base || !/^[a-z0-9]/.test(base)) {
    base = 'worker';
  }
  if (base === 'all' || base === 'coordinator' || base.startsWith('coordinator-')) {
    base = `ext-${base}`;
  }
  base = base.slice(0, 19).replace(/-+$/, '') || 'worker';

  if (!existingNames.has(base)) {
    return base;
  }
  const withSuffix = `${base.slice(0, 19)}-${suffix}`;
  if (!existingNames.has(withSuffix)) {
    return withSuffix;
  }
  let idx = 2;
  while (existingNames.has(`${base.slice(0, 16)}-${suffix}${idx}`)) {
    idx += 1;
  }
  return `${base.slice(0, 16)}-${suffix}${idx}`;
}
