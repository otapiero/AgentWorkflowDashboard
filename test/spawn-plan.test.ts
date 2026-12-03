import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveSpawnPlan } from '../src/orchestrator/spawn-plan.ts';
import { customPhase } from '../src/shared/custom-run.ts';
import type {
  AgentProfile,
  Config,
  PhaseConfig,
  TaskRecord,
} from '../src/shared/types.ts';

let home: string;
let commands: string;

const claude: AgentProfile = {
  launch: 'claude',
  promptMode: 'positional',
  modelFlag: '--model',
  effortFlag: '--effort',
  instructionMode: 'flag',
  instructionFlag: '--append-system-prompt',
};

const copilot: AgentProfile = {
  launch: 'copilot',
  promptMode: 'flag',
  promptFlag: '-i',
  modelFlag: '--model',
  effortFlag: '--effort',
  instructionMode: 'inline',
};

function implementPhase(): PhaseConfig {
  return {
    id: 'implement',
    label: 'Implement',
    actor: 'claude',
    command: 'mc-implementer',
    spawnable: true,
    gate: { type: 'manual' },
  } as PhaseConfig;
}

function config(pipeline: PhaseConfig[] = [implementPhase()]): Config {
  return {
    repo: {
      path: 'C:\\repo',
      owner: 'acme',
      name: 'widgets',
      baseBranch: 'dev',
      branchPrefix: 'alice',
    },
    github: { auth: 'gh-cli', pollIntervalSeconds: 30, copilotReviewerLogin: 'bot' },
    agents: { claude, copilot },
    pipeline,
    server: { port: 4317 },
  } as unknown as Config;
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    issue: 3060,
    title: 'Add progress bar',
    slug: 'add-progress-bar',
    branch: 'alice/3060-Add-progress-bar',
    worktreePath: null,
    prNumber: null,
    prUrl: null,
    manualPhase: null,
    spawnHistory: [],
    ...overrides,
  } as TaskRecord;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mc-spawn-plan-'));
  commands = join(home, 'commands');
  mkdirSync(commands, { recursive: true });
  process.env.MC_HOME = home;
  process.env.MC_CLAUDE_COMMANDS = commands;
  writeFileSync(
    join(commands, 'mc-implementer.md'),
    '---\ndescription: x\n---\nImplement #$ARGUMENTS on `{{branch}}`.\n\n{{customInstructions}}\n',
    'utf8',
  );
});

afterEach(() => {
  delete process.env.MC_HOME;
  delete process.env.MC_CLAUDE_COMMANDS;
  rmSync(home, { recursive: true, force: true });
});

describe('resolveSpawnPlan', () => {
  test('issue runs ignore saved selections for unavailable PRs', () => {
    const p = { host: 'github.com', repository: 'acme/widgets', number: 11, state: 'MERGED', available: false } as import('../src/shared/pr-stack.ts').PrLayer;
    const t = task({ stack: { layers: [p, { ...p, number: 12 }], discoveryComplete: false, selectedKey: 'github.com/acme/widgets/11' } });
    const plan = resolveSpawnPlan(config(), t, implementPhase(), {});
    expect(plan.target).toMatchObject({ branch: 'alice/3060-Add-progress-bar', baseBranch: 'dev' });
    expect(plan.target.layerKey).toBeUndefined();
    expect(plan.promptText).toContain('Implement #3060');
    const raw = resolveSpawnPlan(config(), t, customPhase({ pipeline: config().pipeline, agentNames: ['claude'] }), {}, { rawPrompt: 'Inspect this checkout' });
    expect(raw.promptText).toBe('Inspect this checkout');
    expect(raw.target.layerKey).toBeUndefined();
  });

  test('layer preview uses its actual branch, base and checkout, including raw custom runs', () => {
    writeFileSync(join(commands, 'mc-implementer.md'), '{{branch}} base {{baseBranch}} at {{worktree}}');
    const p = { host: 'github.com', repository: 'acme/widgets', number: 11, state: 'OPEN', headRepository: 'acme/widgets', headBranch: 'alice/child', baseBranch: 'alice/parent', headSha: 'a'.repeat(40), available: true, checkedAt: new Date().toISOString() } as import('../src/shared/pr-stack.ts').PrLayer;
    const t = task({ stack: { layers: [p], discoveryComplete: true } });
    const planned = resolveSpawnPlan(config(), t, implementPhase(), {}, { layerKey: 'github.com/acme/widgets/11' });
    expect(planned.promptText).toContain('alice/child base alice/parent');
    expect(planned.promptText).toContain(planned.target.worktreePath);
    const raw = resolveSpawnPlan(config(), t, implementPhase(), {}, { layerKey: 'github.com/acme/widgets/11', rawPrompt: 'Check this' });
    expect(raw.target).toEqual(planned.target);
    expect(raw.promptText).toBe('Check this');
  });
  test('renders the command with the task context', () => {
    const plan = resolveSpawnPlan(config(), task(), implementPhase(), {}, {});
    expect(plan.command).toBe('mc-implementer');
    expect(plan.agent).toBe('claude');
    expect(plan.promptText).toContain('Implement #3060');
    expect(plan.promptText).toContain('alice/3060-Add-progress-bar');
  });

  test('the prompt is rendered with the configured repository, not a baked-in one', () => {
    // Stand in for what an installed mc-fix-ci.md looks like.
    writeFileSync(
      join(commands, 'mc-implementer.md'),
      'gh pr checks --repo {{owner}}/{{repo}} --base {{baseBranch}} in {{repoPath}}',
      'utf8',
    );
    const cfg = config();
    const plan = resolveSpawnPlan(cfg, task(), implementPhase(), {}, {});
    expect(plan.promptText).toBe(
      `gh pr checks --repo ${cfg.repo.owner}/${cfg.repo.name} --base ${cfg.repo.baseBranch} in ${cfg.repo.path}`,
    );
  });

  test('one-off instructions win over the task-level saved ones', () => {
    const plan = resolveSpawnPlan(
      config(),
      task({ overrides: { instructions: 'saved text' } }),
      implementPhase(),
      {},
      { customInstructions: 'one-off text' },
    );
    expect(plan.promptText).toContain('one-off text');
    expect(plan.promptText).not.toContain('saved text');
  });

  test('falls back to the saved task instructions when none are passed', () => {
    const plan = resolveSpawnPlan(
      config(),
      task({ overrides: { instructions: 'saved text' } }),
      implementPhase(),
      {},
      {},
    );
    expect(plan.promptText).toContain('saved text');
  });

  test("a phase's configured instructions are rendered and come before the run's own", () => {
    // {{branch}} matters: the template's own pass fills only placeholders that
    // come after {{customInstructions}}, so it would leave this one raw.
    const phase = { ...implementPhase(), instructions: 'Review {{branch}} against {{baseBranch}}.' };
    const plan = resolveSpawnPlan(config([phase]), task(), phase, {}, {
      customInstructions: 'Skip the docs this time.',
    });
    const standing = plan.promptText.indexOf('Review alice/3060-Add-progress-bar against dev.');
    expect(standing).toBeGreaterThan(-1);
    expect(plan.promptText.indexOf('Skip the docs this time.')).toBeGreaterThan(standing);
  });

  test('an inline-mode agent carries the standing rules in the prompt body', () => {
    const plan = resolveSpawnPlan(
      config(),
      task(),
      implementPhase(),
      {},
      { agent: 'copilot' },
    );
    expect(plan.agent).toBe('copilot');
    expect(plan.promptText).toContain('worktree that Mission Control already prepared');
  });

  test('a flag-mode agent in a terminal does not, because its flag carries them', () => {
    const plan = resolveSpawnPlan(config(), task(), implementPhase(), {}, { launcher: 'wt' });
    expect(plan.promptText).not.toContain('worktree that Mission Control already prepared');
  });

  test('a flag-mode agent on T3 carries them inline, since a thread gets no CLI flags', () => {
    const plan = resolveSpawnPlan(config(), task(), implementPhase(), {}, { launcher: 't3' });
    expect(plan.agent).toBe('claude');
    expect(plan.promptText.startsWith('You are running inside a git worktree')).toBe(true);
  });

  test('throws when the phase has no command', () => {
    const phase = { ...implementPhase(), command: undefined } as PhaseConfig;
    expect(() => resolveSpawnPlan(config(), task(), phase, {}, {})).toThrow(
      /no command/,
    );
  });

  test('throws when no agent can be resolved', () => {
    // The phase must be the one in the pipeline too: resolveAgent looks the
    // actor up by id, so a locally-modified copy would not change resolution.
    const phase = { ...implementPhase(), actor: 'none' } as PhaseConfig;
    expect(() => resolveSpawnPlan(config([phase]), task(), phase, {}, {})).toThrow(
      /no agent/,
    );
  });
});

describe('resolveSpawnPlan with rawPrompt', () => {
  test('uses the trimmed raw text when the phase has no command', () => {
    const commandless = { ...implementPhase(), command: undefined };
    const plan = resolveSpawnPlan(config(), task(), commandless, {}, {
      rawPrompt: '  Investigate the auth flow.  ',
    });
    expect(plan.promptText).toBe('Investigate the auth flow.');
    expect(plan.command).toBe('raw');
  });

  test('still prepends standing rules for an agent with no system-prompt flag', () => {
    const plan = resolveSpawnPlan(config(), task(), implementPhase(), {}, {
      rawPrompt: 'Investigate the auth flow.',
      agent: 'copilot',
    });
    expect(plan.agent).toBe('copilot');
    expect(plan.promptText.startsWith('You are running inside a git worktree')).toBe(true);
    expect(plan.promptText).toContain('Investigate the auth flow.');
  });
});

describe('resolveSpawnPlan for the synthetic custom phase', () => {
  test('inherits the plan phase actor rather than the first configured agent', () => {
    const pipeline = [
      { id: 'plan', label: 'Plan', actor: 'copilot', command: 'mc-planner', gate: { type: 'manual' } } as PhaseConfig,
      implementPhase(),
    ];
    const custom = customPhase({ pipeline, agentNames: ['claude', 'copilot'] });
    const plan = resolveSpawnPlan(config(pipeline), task(), custom, {}, { rawPrompt: 'go' });
    expect(plan.agent).toBe('copilot');
  });
});
