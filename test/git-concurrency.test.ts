import { expect, test, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { mcRoot, worktreePath } from '../src/orchestrator/paths.ts';
import type { Config } from '../src/shared/types.ts';

const execa = vi.hoisted(() => vi.fn());
vi.mock('execa', () => ({ execa }));
import { ensureWorktree, gatherGitFacts, listBranches } from '../src/orchestrator/worktree.ts';

test('polls and retries skip a linked worktree until Git publishes its first index', async () => {
  vi.stubEnv('MC_PROJECT', 'acme__widgets');
  try {
    const config = { repo: { path: 'C:\\src\\widgets', baseBranch: 'main' } } as Config;
    const path = worktreePath(1);
    const gitDir = join(mcRoot(), 'widgets', '.git', 'worktrees', 'issue-1');
    mkdirSync(path, { recursive: true });
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(path, '.git'), `gitdir: ${relative(path, gitDir)}\n`);
    writeFileSync(join(gitDir, 'index.lock'), '');
    execa.mockImplementation(async (_, args) => ({
      stdout: args[0] === 'status' ? 'D  widget.txt\n?? notes.txt' : '',
    }));

    const poll = () => gatherGitFacts(config, 1, 'alice/1-feature');
    expect((await poll()).dirtyFileCount).toBe(0);
    await expect(ensureWorktree(config, 1, 'alice/1-feature')).rejects.toThrow(/incomplete/i);

    // A later index lock during ordinary editing must not hide real changes.
    writeFileSync(join(gitDir, 'index'), '');
    expect((await poll()).dirtyFileCount).toBe(2);
    await expect(ensureWorktree(config, 1, 'alice/1-feature')).resolves.toMatchObject({ created: false });
  } finally {
    vi.unstubAllEnvs();
  }
});

test('bounds Git processes across callers and releases capacity after a failed command', async () => {
  let active = 0;
  let peak = 0;
  let started = 0;
  const release: (() => void)[] = [];
  execa.mockImplementation(async () => {
    const number = started++;
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => release.push(resolve));
    active--;
    if (number === 0) throw new Error('Git failed');
    return { stdout: `alice/branch-${number}\n` };
  });
  const config = { repo: { path: 'C:\\src\\widgets' } } as Config;
  const calls = Array.from({ length: 13 }, () => listBranches(config));
  // A paused command occupies a slot; starting every caller would spike CPU.
  expect(started).toBe(4);
  for (let completed = 0; completed < 13; completed++) {
    await vi.waitFor(() => expect(release.length).toBeGreaterThan(0));
    release.shift()!();
  }
  const results = await Promise.all(calls);
  expect(peak).toBeLessThanOrEqual(4);
  expect(results[0]).toEqual([]);
  expect(results[12]).toEqual(['alice/branch-12']);
  expect(active).toBe(0);
});
