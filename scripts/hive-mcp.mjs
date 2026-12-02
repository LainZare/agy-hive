import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPrerequisites } from '../lib/env-check.mjs';
import { normalizeConversationId, resolveAppDataDir, resolvePowertoolsDataDir } from '../lib/paths.mjs';
import { collectWorkerSnapshots } from '../lib/powertools-reader.mjs';
import { clearHiveConversation, writePlan } from '../lib/swarm-writer.mjs';
import { createSyncEngine } from '../lib/sync-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(__dirname, '..');

function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string') return pkg.version;
  } catch {}
  return '0.1.0';
}

export const SERVER_INFO = {
  name: 'hive_bridge',
  version: readVersion()
};

export const TOOLS = [
  {
    name: 'hive_status',
    description: 'Check prerequisite plugins (agy-powertools and official Swarm), trigger an immediate bridge sync, and list external workers projected onto the Swarm board.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Optional Antigravity conversation ID to filter workers.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'hive_plan',
    description: 'Write the Swarm Overview plan.json (goal, tasks, threads) and optional board title for a conversation. Soft-merge aware: refuses to overwrite an existing native /swarm plan.json unless force is true.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Target Antigravity conversation ID.'
        },
        title: {
          type: 'string',
          description: 'Optional short board title (4-8 words) shown in the Swarm header.'
        },
        goalTitle: {
          type: 'string',
          description: 'Short Overview goal title (4-8 words).'
        },
        goalLine: {
          type: 'string',
          description: 'Concise Overview goal summary (at most 12 words).'
        },
        tasks: {
          type: 'object',
          description: 'Map of worker roster name to short task description.',
          additionalProperties: { type: 'string' }
        },
        threads: {
          type: 'array',
          description: 'Outcome-grouped work threads shown in the Swarm Overview.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              goal: { type: 'string' },
              tasks: { type: 'array', items: { type: 'string' } }
            },
            required: ['id', 'title', 'tasks']
          }
        },
        force: {
          type: 'boolean',
          description: 'Overwrite an existing plan.json even if not created by Hive.'
        }
      },
      required: ['conversationId', 'goalTitle', 'goalLine'],
      additionalProperties: false
    }
  },
  {
    name: 'hive_clear',
    description: 'Remove Hive-managed external workers from a conversation Swarm board while preserving any native /swarm members.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Target Antigravity conversation ID.'
        }
      },
      required: ['conversationId'],
      additionalProperties: false
    }
  }
];

export function createHiveMcpServer({ appDataDir, powertoolsDataDir } = {}) {
  const resolvedAppData = resolveAppDataDir({ appDataDir });
  const resolvedPtData = powertoolsDataDir || resolvePowertoolsDataDir({ appDataDir: resolvedAppData });
  const engine = createSyncEngine({ appDataDir: resolvedAppData, powertoolsDataDir: resolvedPtData });

  function handleToolCall(name, args = {}) {
    if (name === 'hive_status') {
      const env = checkPrerequisites({ appDataDir: resolvedAppData, powertoolsDataDir: resolvedPtData });
      const syncResult = engine.syncOnce();
      const filterConv = normalizeConversationId(args?.conversationId);
      const allWorkers = collectWorkerSnapshots(resolvedPtData);
      const workers = filterConv
        ? allWorkers.filter((w) => w.parentConversationId === filterConv)
        : allWorkers;
      return {
        ok: env.ok,
        prerequisites: env,
        sync: syncResult,
        swarmPaneLink: '[Swarm](sidecar://swarm/swarm_board/)',
        workers: workers.map((w) => ({
          sessionId: w.sessionId,
          parentConversationId: w.parentConversationId,
          role: w.role,
          backend: w.backend,
          model: w.model,
          status: w.status,
          phase: w.phase,
          step: w.step,
          durationMs: w.durationMs
        }))
      };
    }

    if (name === 'hive_plan') {
      const convId = normalizeConversationId(args?.conversationId);
      if (!convId) {
        return { ok: false, error: 'Valid conversationId is required.' };
      }
      const plan = {
        goal: {
          title: String(args.goalTitle || '').trim(),
          line: String(args.goalLine || '').trim()
        },
        tasks: (args.tasks && typeof args.tasks === 'object' && !Array.isArray(args.tasks)) ? args.tasks : {},
        threads: Array.isArray(args.threads) ? args.threads : []
      };
      const res = writePlan(resolvedAppData, convId, plan, {
        title: typeof args.title === 'string' ? args.title.trim() : '',
        force: Boolean(args.force)
      });
      return { ok: res.written, ...res };
    }

    if (name === 'hive_clear') {
      const convId = normalizeConversationId(args?.conversationId);
      if (!convId) {
        return { ok: false, error: 'Valid conversationId is required.' };
      }
      const res = clearHiveConversation(resolvedAppData, convId);
      return { ok: true, conversationId: convId, ...res };
    }

    throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }

  function dispatch(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const hasId = Object.hasOwn(msg, 'id');
    const id = msg.id;

    if (msg.method === 'initialize') {
      return hasId ? {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: msg.params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      } : null;
    }

    if (msg.method === 'notifications/initialized' || msg.method === 'initialized') {
      return null;
    }

    if (msg.method === 'ping') {
      return hasId ? { jsonrpc: '2.0', id, result: {} } : null;
    }

    if (msg.method === 'tools/list') {
      return hasId ? { jsonrpc: '2.0', id, result: { tools: TOOLS } } : null;
    }

    if (msg.method === 'tools/call') {
      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments || {};
      try {
        const result = handleToolCall(toolName, toolArgs);
        return hasId ? {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: result?.ok === false && Boolean(result?.error)
          }
        } : null;
      } catch (err) {
        return hasId ? {
          jsonrpc: '2.0',
          id,
          error: { code: err?.code || -32603, message: err?.message || 'Tool execution error' }
        } : null;
      }
    }

    if (hasId) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${msg.method}` }
      };
    }
    return null;
  }

  return { dispatch, handleToolCall };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const selfPath = norm(realpathSync(fileURLToPath(import.meta.url)));
    const entryPath = norm(realpathSync(resolve(process.argv[1])));
    return selfPath === entryPath;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const server = createHiveMcpServer();
  process.stdout.on('error', () => {});
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        const reply = server.dispatch(parsed);
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      } catch {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' }
        }) + '\n');
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
