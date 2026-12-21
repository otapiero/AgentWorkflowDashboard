import { expect, test } from 'vitest';

import { buildThreadLaunchInput, taskThreadGroup } from '../src/orchestrator/t3/commands.ts';

test('rejects oversized prompts without truncating instructions', () => {
  const input = {
    commandId: 'cmd-1',
    threadId: 'thread-1',
    projectId: 'project-1',
    title: 'Plan',
    group: { id: 'mc-widgets-1', name: '#1 Feature' },
    worktreePath: 'C:\\src\\widgets',
    branch: 'alice/feature',
    modelSelection: { instanceId: 'codex', model: 'gpt-5.6-sol' },
    modes: { runtimeMode: 'approval-required' as const, interactionMode: 'plan' as const },
    messageId: 'message-1',
    prompt: 'x'.repeat(120_000),
  };

  expect(buildThreadLaunchInput(input).initialMessage.text).toBe(input.prompt);
  expect(() => buildThreadLaunchInput({ ...input, prompt: `${input.prompt}x` })).toThrow(/120,000/);
});

test('threads of one task share a group that no other task or repo joins', () => {
  const widgets = { owner: 'acme', name: 'widgets.js' };
  const group = taskThreadGroup(widgets, { issue: 12, title: 'Add search' });

  expect(group.name).toBe('#12 Add search');
  expect(taskThreadGroup(widgets, { issue: 12, title: 'Add search' })).toEqual(group);
  expect(taskThreadGroup(widgets, { issue: 13, title: 'Add search' }).id).not.toBe(group.id);
  expect(taskThreadGroup({ owner: 'acme', name: 'gadgets' }, { issue: 12, title: 'Add search' }).id).not.toBe(group.id);
});

test('group stays within the limits T3 rejects a launch for', () => {
  // The 80-character cut lands just after a space.
  const title = `${'x'.repeat(75)} and more`;
  const group = taskThreadGroup({ owner: 'acme', name: `widgets.${'y'.repeat(90)}` }, { issue: 12, title });

  expect(group.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  expect(group.name).toBe(`#12 ${'x'.repeat(75)}`);
});
