import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveAppDataDir, resolvePowertoolsDataDir } from './paths.mjs';

function safeReadJson(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function checkPrerequisites({ appDataDir, powertoolsDataDir, home = homedir(), env = process.env } = {}) {
  const resolvedAppData = resolveAppDataDir({ appDataDir, home, env });
  const resolvedPtData = powertoolsDataDir || resolvePowertoolsDataDir({ appDataDir: resolvedAppData, home, env });

  const ptPluginDir = join(home, '.gemini', 'config', 'plugins', 'agy-powertools');
  const swarmPluginDir = join(resolvedAppData, 'builtin', 'plugins', 'swarm');
  const configPath = join(home, '.gemini', 'config', 'config.json');

  const ptInstalled = existsSync(join(ptPluginDir, 'plugin.json'));
  const swarmInstalled = existsSync(join(swarmPluginDir, 'plugin.json'));

  const userConfig = safeReadJson(configPath);
  const disabledPlugins = new Set(
    Array.isArray(userConfig?.disabledPlugins) ? userConfig.disabledPlugins.map(String) : []
  );

  const ptDisabled = disabledPlugins.has('agy-powertools');
  const swarmDisabled = disabledPlugins.has('swarm');

  // Defensively check agy-powertools settings.json for external subagent toggle
  const ptSettings = safeReadJson(join(resolvedPtData, 'settings.json'));
  let externalSubagentEnabled = null;
  if (ptSettings) {
    if (typeof ptSettings.externalSubagentEnabled === 'boolean') {
      externalSubagentEnabled = ptSettings.externalSubagentEnabled;
    } else if (typeof ptSettings.externalSubagentsEnabled === 'boolean') {
      externalSubagentEnabled = ptSettings.externalSubagentsEnabled;
    } else if (typeof ptSettings.enableExternalSubagent === 'boolean') {
      externalSubagentEnabled = ptSettings.enableExternalSubagent;
    }
  }

  const warnings = [];
  if (!ptInstalled) {
    warnings.push('`agy-powertools` plugin is not installed under `~/.gemini/config/plugins/agy-powertools`.');
  } else if (ptDisabled) {
    warnings.push('`agy-powertools` appears disabled. Enable it at [Agy Powertools](customization://agy-powertools).');
  }
  if (externalSubagentEnabled === false) {
    warnings.push('External subagents are turned off in `agy-powertools` Settings. Enable them in Powertools Settings.');
  }
  if (!swarmInstalled) {
    warnings.push('Official built-in `Swarm` plugin was not found under `builtin/plugins/swarm`.');
  } else if (swarmDisabled) {
    warnings.push('Official `Swarm` plugin appears disabled. Keep it enabled at [Swarm](customization://swarm) so the side pane can render.');
  }

  return {
    ok: warnings.length === 0,
    appDataDir: resolvedAppData,
    powertoolsDataDir: resolvedPtData,
    powertools: {
      installed: ptInstalled,
      disabled: ptDisabled,
      externalSubagentEnabled
    },
    swarm: {
      installed: swarmInstalled,
      disabled: swarmDisabled
    },
    warnings
  };
}
