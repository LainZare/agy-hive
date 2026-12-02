import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { resolveAppDataDir, sanitizeMemberName, swarmDir, transcriptPath, workerConversationId } from '../lib/paths.mjs';
import { createSyncEngine } from '../lib/sync-engine.mjs';
import { createHiveMcpServer } from '../scripts/hive-mcp.mjs';

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'agy-hive-test-'));
  const appDataDir = join(root, 'antigravity');
  const powertoolsDataDir = join(appDataDir, 'plugin_data', 'agy-powertools');
  const liveDir = join(powertoolsDataDir, 'external-workers', 'live-status');
  const sessDir = join(powertoolsDataDir, 'external-workers', 'sessions');
  mkdirSync(liveDir, { recursive: true });
  mkdirSync(sessDir, { recursive: true });
  return {
    root,
    appDataDir,
    powertoolsDataDir,
    liveDir,
    sessDir,
    cleanup: () => rmSync(root, { recursive: true, force: true })
  };
}

function writeLive(liveDir, sessionId, record) {
  writeFileSync(
    join(liveDir, `${sessionId}.json`),
    JSON.stringify({ updatedAt: Date.now(), record }, null, 2),
    'utf8'
  );
}

describe('paths helpers', () => {
  it('resolves appDataDir from sidecar ANTIGRAVITY_EXECUTABLE_DATA_DIR and PLUGIN_DATA', () => {
    const fromSidecar = resolveAppDataDir({
      env: {
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: '/home/dev/.gemini/antigravity/sidecar_data/hive/hive_bridge/data'
      }
    });
    assert.ok(fromSidecar.replace(/\\/g, '/').endsWith('/home/dev/.gemini/antigravity'));

    const fromPlugin = resolveAppDataDir({
      env: {
        PLUGIN_DATA: '/home/dev/.gemini/antigravity/plugin_data/hive'
      }
    });
    assert.ok(fromPlugin.replace(/\\/g, '/').endsWith('/home/dev/.gemini/antigravity'));
  });

  it('generates deterministic UUIDv4-formatted worker conversation IDs', () => {
    const id1 = workerConversationId('ext_abc123');
    const id2 = workerConversationId('ext_abc123');
    const id3 = workerConversationId('ext_xyz789');
    assert.equal(id1, id2);
    assert.notEqual(id1, id3);
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('sanitizes roster names and avoids reserved or duplicate names', () => {
    const used = new Set();
    const n1 = sanitizeMemberName('coordinator', 's1', used);
    assert.ok(!n1.startsWith('coordinator'));
    used.add(n1);

    const n2 = sanitizeMemberName('Backend Worker!', 's2', used);
    assert.equal(n2, 'backend-worker');
    used.add(n2);

    const n3 = sanitizeMemberName('Backend Worker!', 's3', used);
    assert.notEqual(n3, n2);
    assert.ok(n3.startsWith('backend-worker-'));
    assert.ok(n3.length <= 24);
  });
});

describe('sync-engine lifecycle & telemetry', () => {
  it('projects running -> progress -> completed worker with telemetry and clean turn end', () => {
    const env = makeTempEnv();
    try {
      const parentConv = '11111111-1111-4111-8111-111111111111';
      const engine = createSyncEngine({
        appDataDir: env.appDataDir,
        powertoolsDataDir: env.powertoolsDataDir,
        checkPidAlive: () => true
      });

      writeLive(env.liveDir, 'ext_001', {
        sessionId: 'ext_001',
        runId: 'run_1',
        parentConversationId: parentConv,
        pid: 99999,
        backend: 'codex',
        role: 'Backend Fixer',
        model: 'gpt-5.4',
        cwd: 'd:/repo',
        permission: 'workspace-write',
        status: 'running',
        phase: 'reading files',
        step: 1,
        maxSteps: 10,
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_001_000
      });

      const r1 = engine.syncOnce();
      assert.equal(r1.activeCount, 1);

      const sDir = swarmDir(env.appDataDir, parentConv);
      const members1 = JSON.parse(readFileSync(join(sDir, 'members.json'), 'utf8'));
      assert.ok(members1.members.coordinator);
      assert.ok(members1.members['backend-fixer']);
      assert.equal(members1.members['backend-fixer'].local, false);
      assert.equal(members1.members['backend-fixer'].wake_mode, 'working');

      const workerConv = members1.members['backend-fixer'].conversation_id;
      const tr1 = readFileSync(transcriptPath(env.appDataDir, workerConv), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(tr1[tr1.length - 1].type, 'PLANNER_RESPONSE');
      assert.ok(tr1[tr1.length - 1].tool_calls.length > 0);

      // Advance step
      writeLive(env.liveDir, 'ext_001', {
        sessionId: 'ext_001',
        runId: 'run_1',
        parentConversationId: parentConv,
        pid: 99999,
        backend: 'codex',
        role: 'Backend Fixer',
        model: 'gpt-5.4',
        cwd: 'd:/repo',
        permission: 'workspace-write',
        status: 'running',
        phase: 'editing auth.ts',
        step: 2,
        maxSteps: 10,
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_005_000
      });
      engine.syncOnce();

      // Complete with telemetry & touchedFiles
      writeLive(env.liveDir, 'ext_001', {
        sessionId: 'ext_001',
        runId: 'run_1',
        parentConversationId: parentConv,
        pid: 99999,
        backend: 'codex',
        role: 'Backend Fixer',
        model: 'gpt-5.4',
        cwd: 'd:/repo',
        permission: 'workspace-write',
        status: 'completed',
        phase: 'completed',
        step: 3,
        maxSteps: 10,
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_018_400,
        finishedAt: 1_700_000_018_400,
        durationMs: 18400,
        usage: { inputTokens: 12000, outputTokens: 1500, totalTokens: 13500 },
        contextWindow: 128000,
        speedTps: 64.2,
        touchedFiles: [{ path: 'src/auth.ts', added: 14, removed: 3 }],
        totalAdded: 14,
        totalRemoved: 3,
        summary: 'Fixed token refresh race condition.'
      });
      engine.syncOnce();
      // Second sync must be idempotent (no duplicate [done] post)
      engine.syncOnce();

      const boardLines = readFileSync(join(sDir, 'board.jsonl'), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(boardLines.length, 2);
      assert.equal(boardLines[0].agent, 'coordinator');
      assert.match(boardLines[0].text, /@backend-fixer/);
      assert.equal(boardLines[1].agent, 'backend-fixer');
      assert.match(boardLines[1].text, /@coordinator \[done\]/);
      assert.match(boardLines[1].text, /64\.2 tok\/s/);
      assert.match(boardLines[1].text, /src\/auth\.ts/);

      const tr2 = readFileSync(transcriptPath(env.appDataDir, workerConv), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      const lastStep = tr2[tr2.length - 1];
      assert.equal(lastStep.type, 'PLANNER_RESPONSE');
      assert.deepEqual(lastStep.tool_calls, []);
    } finally {
      env.cleanup();
    }
  });

  it('writes ERROR_MESSAGE only on failed status and self-heals disappeared live-status files', () => {
    const env = makeTempEnv();
    try {
      const parentConv = '22222222-2222-4222-8222-222222222222';
      const engine = createSyncEngine({
        appDataDir: env.appDataDir,
        powertoolsDataDir: env.powertoolsDataDir,
        checkPidAlive: () => true
      });

      writeLive(env.liveDir, 'ext_fail', {
        sessionId: 'ext_fail',
        runId: 'run_f',
        parentConversationId: parentConv,
        role: 'Failing Worker',
        model: 'gpt-5.4',
        status: 'failed',
        error: 'API 429 rate limited',
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_002_000
      });
      writeLive(env.liveDir, 'ext_vanish', {
        sessionId: 'ext_vanish',
        runId: 'run_v',
        parentConversationId: parentConv,
        pid: 12345,
        role: 'Vanish Worker',
        model: 'gpt-5.4',
        status: 'running',
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_002_000
      });

      engine.syncOnce();

      const failConv = workerConversationId('ext_fail');
      const failTr = readFileSync(transcriptPath(env.appDataDir, failConv), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(failTr[failTr.length - 1].type, 'ERROR_MESSAGE');
      assert.equal(failTr[failTr.length - 1].status, 'ERROR');

      // Remove live-status for running worker -> next sync must close its transcript cleanly
      unlinkSync(join(env.liveDir, 'ext_vanish.json'));
      engine.syncOnce();

      const vanishConv = workerConversationId('ext_vanish');
      const vanishTr = readFileSync(transcriptPath(env.appDataDir, vanishConv), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(vanishTr[vanishTr.length - 1].type, 'PLANNER_RESPONSE');
      assert.deepEqual(vanishTr[vanishTr.length - 1].tool_calls, []);
    } finally {
      env.cleanup();
    }
  });
});

describe('soft-merge with native /swarm & MCP tools', () => {
  it('preserves native members & plan.json, and hive_clear only removes Hive workers', () => {
    const env = makeTempEnv();
    try {
      const parentConv = '33333333-3333-4333-8333-333333333333';
      const sDir = swarmDir(env.appDataDir, parentConv);
      mkdirSync(sDir, { recursive: true });

      // Pre-populate native /swarm state
      writeFileSync(join(sDir, 'members.json'), JSON.stringify({
        title: 'Native Swarm',
        members: {
          coordinator: { conversation_id: parentConv, role: 'coordinator', wake_mode: 'working' },
          'native-auditor': { conversation_id: '44444444-4444-4444-8444-444444444444', role: 'worker', wake_mode: 'mentions' }
        }
      }, null, 2));
      writeFileSync(join(sDir, 'board.jsonl'), JSON.stringify({
        seq: 5,
        agent: 'coordinator',
        text: '@native-auditor audit started',
        time: '2026-12-02 20:00:00'
      }) + '\n');
      writeFileSync(join(sDir, 'plan.json'), JSON.stringify({
        goal: { title: 'Native Goal', line: 'Owned by native swarm' }
      }));

      writeLive(env.liveDir, 'ext_merge', {
        sessionId: 'ext_merge',
        runId: 'run_m',
        parentConversationId: parentConv,
        role: 'Codex Helper',
        model: 'gpt-5.4',
        status: 'completed',
        summary: 'Merged cleanly.',
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_003_000
      });

      const mcp = createHiveMcpServer({
        appDataDir: env.appDataDir,
        powertoolsDataDir: env.powertoolsDataDir
      });

      // Initialize & list tools
      const initRes = mcp.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.equal(initRes.result.serverInfo.name, 'hive_bridge');
      const listRes = mcp.dispatch({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      assert.deepEqual(listRes.result.tools.map((t) => t.name), ['hive_status', 'hive_plan', 'hive_clear']);

      // hive_status triggers syncOnce
      const statusRes = mcp.handleToolCall('hive_status', { conversationId: parentConv });
      assert.equal(statusRes.workers.length, 1);

      const mergedMembers = JSON.parse(readFileSync(join(sDir, 'members.json'), 'utf8'));
      assert.ok(mergedMembers.members['native-auditor'], 'native member must be preserved');
      assert.ok(mergedMembers.members['codex-helper'], 'hive worker must be merged in');
      assert.equal(mergedMembers.title, 'Native Swarm');

      const boardLines = readFileSync(join(sDir, 'board.jsonl'), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(boardLines[0].seq, 5);
      assert.equal(boardLines[1].seq, 6);
      assert.equal(boardLines[2].seq, 7);

      // hive_plan must refuse to overwrite native plan.json without force
      const planRefused = mcp.handleToolCall('hive_plan', {
        conversationId: parentConv,
        goalTitle: 'Hive Goal',
        goalLine: 'Should not clobber'
      });
      assert.equal(planRefused.ok, false);

      // hive_clear removes only Hive member and keeps native swarm intact
      const cleared = mcp.handleToolCall('hive_clear', { conversationId: parentConv });
      assert.equal(cleared.removedMembers, 1);
      assert.equal(cleared.preservedNativeMembers, 1);
      assert.ok(existsSync(join(sDir, 'members.json')));
      const afterClear = JSON.parse(readFileSync(join(sDir, 'members.json'), 'utf8'));
      assert.ok(afterClear.members['native-auditor']);
      assert.equal(afterClear.members['codex-helper'], undefined);
    } finally {
      env.cleanup();
    }
  });
});

describe('rich board content, multi-turn resume, and Markdown log', () => {
  it('renders task prompts, action highlights, [max-steps], Turn 2 resume, and full Markdown log', () => {
    const env = makeTempEnv();
    try {
      const parentConv = '55555555-5555-4555-8555-555555555555';
      const engine = createSyncEngine({
        appDataDir: env.appDataDir,
        powertoolsDataDir: env.powertoolsDataDir,
        checkPidAlive: () => true
      });

      // Turn 1 hits max steps
      writeFileSync(join(env.sessDir, 'ext_rich.json'), JSON.stringify({
        sessionId: 'ext_rich',
        parentConversationId: parentConv,
        role: 'quotation-core',
        model: 'group/auto',
        permission: 'workspace-write',
        status: 'completed',
        step: 12,
        maxSteps: 12,
        turns: [
          {
            id: 't1',
            runId: 'run_t1',
            prompt: 'Explore the quotation module and draft src/core/quotation.ts.',
            startedAt: 1_700_000_000_000,
            finishedAt: 1_700_000_050_000,
            durationMs: 50000,
            status: 'completed',
            finalText: 'Reached maximum step limit (12) before final completion.',
            steps: [
              {
                index: 1,
                text: 'Exploring src/core structure first.',
                toolCalls: [
                  { name: 'list_dir', summary: '8 entries in src', ok: true },
                  { name: 'read_file', summary: 'AGENTS.md (L1-43)', ok: true }
                ]
              }
            ]
          }
        ]
      }));
      writeLive(env.liveDir, 'ext_rich', {
        sessionId: 'ext_rich',
        runId: 'run_t1',
        parentConversationId: parentConv,
        role: 'quotation-core',
        model: 'group/auto',
        permission: 'workspace-write',
        status: 'completed',
        step: 12,
        maxSteps: 12,
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_050_000
      });

      engine.syncOnce();

      // Turn 2 resumes and completes with real finalText + touchedFiles
      writeFileSync(join(env.sessDir, 'ext_rich.json'), JSON.stringify({
        sessionId: 'ext_rich',
        parentConversationId: parentConv,
        role: 'quotation-core',
        model: 'group/auto',
        permission: 'workspace-write',
        status: 'completed',
        step: 18,
        maxSteps: 30,
        touchedFiles: [{ path: 'src/core/quotation.ts', added: 220, removed: 5 }],
        turns: [
          {
            id: 't1',
            runId: 'run_t1',
            prompt: 'Explore the quotation module and draft src/core/quotation.ts.',
            startedAt: 1_700_000_000_000,
            finishedAt: 1_700_000_050_000,
            durationMs: 50000,
            status: 'completed',
            finalText: 'Reached maximum step limit (12) before final completion.',
            steps: []
          },
          {
            id: 't2',
            runId: 'run_t2',
            prompt: 'Write src/core/quotation.ts and export it now.',
            startedAt: 1_700_000_060_000,
            finishedAt: 1_700_000_120_000,
            durationMs: 60000,
            status: 'completed',
            finalText: 'Implemented quotation calculator and unit tests.',
            steps: [
              {
                index: 1,
                text: 'Writing quotation.ts and exports.',
                toolCalls: [
                  { name: 'write_file', summary: 'src/core/quotation.ts', ok: true, added: 220, removed: 5 }
                ]
              }
            ]
          }
        ]
      }));
      writeLive(env.liveDir, 'ext_rich', {
        sessionId: 'ext_rich',
        runId: 'run_t2',
        parentConversationId: parentConv,
        role: 'quotation-core',
        model: 'group/auto',
        permission: 'workspace-write',
        status: 'completed',
        step: 18,
        maxSteps: 30,
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_120_000
      });

      engine.syncOnce();

      const sDir = swarmDir(env.appDataDir, parentConv);
      const posts = readFileSync(join(sDir, 'board.jsonl'), 'utf8')
        .trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(posts.length, 4);
      assert.match(posts[0].text, /Task: Explore the quotation module/);
      assert.match(posts[1].text, /\[max-steps\]/);
      assert.match(posts[1].text, /Actions: read x2/);
      assert.match(posts[2].text, /Resumed \(Turn 2\)/);
      assert.match(posts[2].text, /Task: Write src\/core\/quotation\.ts/);
      assert.match(posts[3].text, /\[done\] quotation-core \(Turn 2\)/);
      assert.match(posts[3].text, /Implemented quotation calculator/);
      assert.match(posts[3].text, /Log: .*\/logs\/quotation-core\.md/);

      const logMd = readFileSync(join(sDir, 'logs', 'quotation-core.md'), 'utf8');
      assert.match(logMd, /## Turn 1/);
      assert.match(logMd, /## Turn 2/);
      assert.match(logMd, /Implemented quotation calculator/);
    } finally {
      env.cleanup();
    }
  });
});
