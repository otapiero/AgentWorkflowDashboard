import { createHash } from 'node:crypto';

import type { AgentProfile, Config, T3PhaseModes, TaskRecord } from '../../shared/types.ts';
import type { ModelOptionDescriptor } from './instances.ts';

/**
 * The commands Mission Control sends to T3 Code, as plain data.
 *
 * Pure by design: every payload here was checked against the schemas in T3
 * 0.1.0's shipped bundle, and keeping them free of I/O is what lets that
 * check be a unit test rather than an integration one.
 *
 * All ids are caller-supplied. T3 treats them as opaque non-empty strings, so
 * crypto.randomUUID() is the natural choice and command ids stay idempotency
 * keys the caller controls.
 */

export interface ModelSelection {
  instanceId: string;
  model: string;
  options?: Array<{ id: string; value: string }>;
}

/**
 * Render the resolved agent/model/effort as a T3 ModelSelection.
 *
 * The sibling of buildAgentArgs: the same three-tier resolution feeds both,
 * and only the output format differs. Returns null when the choice cannot be
 * expressed — an agent with no t3Instance, or no concrete model — so the
 * caller can say why instead of sending a dispatch that will be rejected.
 */
export function buildModelSelection(
  profile: AgentProfile,
  opts: {
    model?: string | null;
    effort?: string | null;
    descriptors?: readonly ModelOptionDescriptor[];
  },
): ModelSelection | null {
  const instanceId = profile.t3Instance;
  if (!instanceId) return null;

  const model = opts.model ?? profile.model ?? null;
  // 'default' is Mission Control's own "let the CLI decide" sentinel. T3
  // requires a real model name, so there is nothing to send.
  if (!model || model === 'default') return null;

  const selection: ModelSelection = { instanceId, model };
  const option = opts.effort ? effortOption(opts.effort, opts.descriptors) : null;
  if (option) selection.options = [option];
  return selection;
}

/**
 * Which knob the operator's effort belongs to, in this instance's vocabulary.
 *
 * T3 hands the selected options straight to the provider driver, which reads
 * the ones it knows by id and ignores the rest — so a wrong id is not an
 * error, it is a run at the model's default. That is exactly what shipped:
 * 'effort' is claudeAgent's id, but codex names the same scale
 * 'reasoningEffort' and opencode calls it 'variant', so every codex launch
 * dropped the choice and ran at gpt-5.6-sol's default of low.
 *
 * The descriptor is therefore chosen by the value rather than by a table of
 * ids: the scale that offers 'xhigh' is the scale the operator picked from.
 * That validates the value and finds the id in one step, and needs no edit
 * when a provider adds a knob. With no descriptors to consult — an older T3
 * cache, or a test fixture — 'effort' remains the fallback.
 */
function effortOption(
  effort: string,
  descriptors: readonly ModelOptionDescriptor[] | undefined,
): { id: string; value: string } | null {
  if (!descriptors) return { id: 'effort', value: effort };
  const match = descriptors.find((descriptor) => descriptor.values.includes(effort));
  return match ? { id: match.id, value: effort } : null;
}

/** The efforts this model actually offers, for a refusal that can be acted on. */
export function offeredEfforts(
  descriptors: readonly ModelOptionDescriptor[] | undefined,
): string[] {
  const scale = descriptors?.find((descriptor) =>
    descriptor.values.some((value) => EFFORT_WORDS.has(value)),
  );
  return scale ? [...scale.values] : [];
}

/**
 * Words that only ever name a reasoning level. Used to tell an effort scale
 * apart from the other select knobs (serviceTier, contextWindow, agent) when
 * reporting what a model offers.
 */
const EFFORT_WORDS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export type InstanceModelResolution =
  | { ok: true; model: string }
  | { ok: false; error: string };

/**
 * Reconcile a Mission Control model name with what the T3 instance offers.
 *
 * An agent's `models` list is written for the CLI the 'wt' launcher runs, and
 * that vocabulary is not always the instance's. The clearest case is copilot:
 * its list holds copilot CLI names, but its t3Instance is OpenCode, whose
 * adapter takes only 'provider/model' — so `claude-sonnet-5` came back as
 * "OpenCode model selection must use the 'provider/model' format", thrown
 * inside T3 at sendTurn, long after the operator's click.
 *
 * Qualifying against the instance's own slugs lets one list serve both
 * launchers, and turns the rest into a sentence on the card. Ambiguity is
 * refused rather than guessed: picking a provider for the operator would be
 * choosing who bills them.
 *
 * The other case is claude, whose list holds the CLI's family aliases —
 * 'opus', 'sonnet', 'haiku'. The claudeAgent instance advertises released
 * slugs (claude-opus-5, claude-opus-4-8, …), so 'opus' matched nothing and the
 * launch was refused outright. An alias names a family, and the CLI reads it
 * as that family's newest release; resolving it the same way here keeps the
 * two launchers agreeing on what the operator picked.
 *
 * An instance that advertises no models is not evidence of anything, so the
 * name passes through untouched.
 */
export function resolveInstanceModel(
  model: string,
  instanceModels: string[],
): InstanceModelResolution {
  if (instanceModels.length === 0 || instanceModels.includes(model)) {
    return { ok: true, model };
  }

  const qualified = instanceModels.filter((slug) => slug.endsWith(`/${model}`));
  if (qualified.length === 1 && qualified[0]) return { ok: true, model: qualified[0] };
  if (qualified.length > 1) return ambiguous(model, qualified);

  const family = instanceModels.filter((slug) => namesFamily(slug, model));
  const newest = family[0] && newestRelease(family, model);
  if (newest) {
    // Two providers serving the same family is the copilot ambiguity again:
    // the version ordering cannot say which account gets billed.
    if (new Set(family.map(providerOf)).size > 1) return ambiguous(model, family);
    return { ok: true, model: newest };
  }

  return {
    ok: false,
    error: `it does not offer '${model}'. It offers: ${instanceModels.join(', ')}.`,
  };
}

function ambiguous(model: string, matches: string[]): InstanceModelResolution {
  return {
    ok: false,
    error: `'${model}' names more than one of its models (${matches.join(', ')}). Use the full slug.`,
  };
}

function providerOf(slug: string): string {
  const cut = slug.indexOf('/');
  return cut === -1 ? '' : slug.slice(0, cut);
}

function segmentsOf(slug: string): string[] {
  return slug.slice(slug.indexOf('/') + 1).split('-');
}

/** True when the slug is `<vendor>-<family>-<version…>`, e.g. claude-opus-4-8. */
function namesFamily(slug: string, family: string): boolean {
  const parts = segmentsOf(slug);
  const at = parts.indexOf(family);
  return at !== -1 && at < parts.length - 1;
}

/**
 * The family member with the highest version, comparing the segments after
 * the family name as numbers: claude-opus-5 [5] outranks claude-opus-4-8
 * [4, 8]. A missing segment counts as 0, so a dated slug beats its base.
 */
function newestRelease(family: string[], name: string): string | undefined {
  const version = (slug: string) =>
    segmentsOf(slug)
      .slice(segmentsOf(slug).indexOf(name) + 1)
      .map((part) => Number.parseInt(part, 10) || 0);

  return [...family].sort((a, b) => {
    const [left, right] = [version(a), version(b)];
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const diff = (right[i] ?? 0) - (left[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  })[0];
}

export interface ThreadGroup {
  id: string;
  name: string;
}

/** T3 rejects the whole launch when a group name is longer than this. */
const MAX_GROUP_NAME = 80;

/**
 * The T3 sidebar group shared by every thread launched for one task.
 *
 * T3 has no group record: threads carrying the same id are the group. The id
 * is therefore derived rather than stored, so it survives lost state and
 * matches across machines. The repo is hashed because T3 allows only 64
 * characters of [a-zA-Z0-9_-], and repo names may hold dots.
 *
 * T3 ignores the group while its "Thread groups" setting is off, so there is
 * nothing to check before sending it.
 */
export function taskThreadGroup(
  repo: Pick<Config['repo'], 'owner' | 'name'>,
  task: Pick<TaskRecord, 'issue' | 'title'>,
): ThreadGroup {
  const repoKey = createHash('sha256')
    .update(`${repo.owner}/${repo.name}`.toLowerCase())
    .digest('hex')
    .slice(0, 12);
  return {
    id: `mc-${repoKey}-${task.issue}`,
    // Trimmed after the cut: T3 also rejects a name ending in a space.
    name: `#${task.issue} ${task.title}`.slice(0, MAX_GROUP_NAME).trim(),
  };
}

export interface ThreadLaunchInput {
  commandId: string;
  threadId: string;
  projectId: string;
  title: string;
  group: ThreadGroup;
  modelSelection: ModelSelection;
  runtimeMode: T3PhaseModes['runtimeMode'];
  interactionMode: T3PhaseModes['interactionMode'];
  workspaceStrategy: { type: 'existing_worktree'; worktreePath: string; branch: string };
  initialMessage: { messageId: string; text: string; attachments: [] };
}

/** Bind the existing issue checkout before T3 prepares and starts the run. */
export function buildThreadLaunchInput(input: {
  commandId: string;
  threadId: string;
  projectId: string;
  title: string;
  group: ThreadGroup;
  worktreePath: string;
  branch: string;
  modelSelection: ModelSelection;
  modes: T3PhaseModes;
  messageId: string;
  prompt: string;
}): ThreadLaunchInput {
  validateT3Prompt(input.prompt);
  return {
    commandId: input.commandId,
    threadId: input.threadId,
    projectId: input.projectId,
    title: input.title,
    group: input.group,
    modelSelection: input.modelSelection,
    runtimeMode: input.modes.runtimeMode,
    interactionMode: input.modes.interactionMode,
    workspaceStrategy: { type: 'existing_worktree', worktreePath: input.worktreePath, branch: input.branch },
    initialMessage: { messageId: input.messageId, text: input.prompt, attachments: [] },
  };
}

/** T3 validates provider input asynchronously, after accepting dispatch. */
export function validateT3Prompt(prompt: string): void {
  if (prompt.length > 120_000) {
    throw new Error(`T3 prompt has ${prompt.length.toLocaleString('en-US')} characters; its limit is 120,000. Shorten the instructions or use an artifact manifest reference.`);
  }
}
