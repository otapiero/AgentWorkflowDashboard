import { execa } from 'execa';
import { SUBPROCESS_TIMEOUT_MS } from './exec.ts';

const MAX_GIT_COMMANDS = 4;
// Populating a large checkout can take minutes even on a healthy machine.
const WORKTREE_ADD_TIMEOUT_MS = 15 * 60_000;
let active = 0;
const waiting: (() => void)[] = [];

/** Share a process budget between background scans and user-triggered Git work. */
export async function runGit(args: string[], cwd: string): Promise<{ stdout: string }> {
  if (active >= MAX_GIT_COMMANDS) {
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    const timeout = args[0] === 'worktree' && args[1] === 'add'
      ? WORKTREE_ADD_TIMEOUT_MS
      : SUBPROCESS_TIMEOUT_MS;
    return await execa('git', args, { cwd, reject: true, timeout });
  } finally {
    // Transfer the occupied slot directly. Decrementing first would allow a
    // new caller to overtake the awakened caller and exceed the budget.
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
