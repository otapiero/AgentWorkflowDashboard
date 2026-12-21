import { beforeEach, describe, expect, test, vi } from 'vitest';

const execa = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({ execa, execaSync: vi.fn(() => ({ stdout: '' })) }));

import { createStackCollector } from '../src/orchestrator/github-stack.ts';
import { newTask } from '../src/orchestrator/state.ts';
import { ensureWorktree, listBranches } from '../src/orchestrator/worktree.ts';
import type { Config } from '../src/shared/types.ts';

const config = {
  repo: { path: 'C:\\src\\widgets', owner: 'acme', name: 'widgets', baseBranch: 'main', branchPrefix: 'alice' },
  github: { auth: 'gh-cli', pollIntervalSeconds: 30, copilotReviewerLogin: 'bot' },
  agents: {},
  pipeline: [],
  server: { port: 4317 },
} satisfies Config;

beforeEach(() => {
  execa.mockReset();
  execa.mockResolvedValue({ stdout: '' });
});

/**
 * Every reconcile runs behind one serialized promise, so an external command
 * that never returns wedges the board for good. Each call must be bounded.
 */
describe('external commands are bounded', () => {
  test('a slow checkout can finish without extending the deadline for background branch scans', async () => {
    vi.stubEnv('MC_PROJECT', 'acme__widgets');
    try {
      await ensureWorktree(config, 1, 'alice/1-feature');
      const timeoutFor = (command: string) =>
        execa.mock.calls.find(([, args]) => args[0] === command)?.[2].timeout;
      expect(timeoutFor('branch')).toBeLessThan(90_000);
      expect(timeoutFor('worktree')).toBeGreaterThan(5 * 60_000);
      expect(Number.isFinite(timeoutFor('worktree'))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('a timed-out gh degrades to an unavailable board rather than hanging', async () => {
    const timedOut = Object.assign(new Error('Command timed out'), { timedOut: true });
    execa.mockRejectedValue(timedOut);
    await expect(createStackCollector(config).collect([newTask(3060, 'Feature', 'alice')])).resolves.toMatchObject({ unavailable: new Set([3060]) });
  });

  test('a timed-out git degrades to an empty branch list rather than hanging', async () => {
    execa.mockRejectedValue(Object.assign(new Error('Command timed out'), { timedOut: true }));
    await expect(listBranches(config)).resolves.toEqual([]);
  });
});
