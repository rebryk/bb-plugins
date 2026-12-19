// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderSlot } from '@get-bb/plugin-sdk/testing/app';
import { MobileTaskHeader, taskFromPath } from './mobile-header';
import { rpcContract, type Task } from './shared';
const task = (id: string): Task => ({ id, agentId: 'general', threadId: id, title: id, projectId: 'project', projectName: '', state: 'needs-you', ask: null, needsSince: null, etaAt: null, completed: 0, total: 0, runningAgents: 0, snoozeUntil: null, updatedAt: 0, execution: null, routingReason: null, pendingWorkers: [], artifacts: [] });
beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function mount(path: string, completeTask = vi.fn(async (_: { taskId: string }) => null)) {
  const snoozeTask = vi.fn(async (_: { taskId: string; until: number | null }) => null);
  const slot = renderSlot<{ subPath: string }, typeof rpcContract>({ component: MobileTaskHeader }, { subPath: path }, { pluginId: 'fluently-agents', experimental_rpcContract: rpcContract, rpc: { board: () => ({ agents: [], tasks: [task('a'), task('b')], runningAgents: 0 }), completeTask, snoozeTask, reopenTask: () => null, openAgent: () => ({ threadId: 'a' }), saveAgent: input => ({ avatar: '', instructions: '', projectId: null, execution: null, ...input, id: input.id ?? 'general', threadId: null }) } });
  return { slot, completeTask, snoozeTask };
}
describe('native mobile task actions', () => {
  it('decodes a single task segment and rejects malformed routes', () => {
    expect(taskFromPath('task/existing%3Athr_a')).toBe('existing:thr_a');
    for (const path of ['', 'task/%ZZ', 'task/a/extra', 'other/a']) expect(taskFromPath(path)).toBeNull();
  });
  it('keeps two pane action targets independent and sends once', async () => {
    const first = mount('task/a'); const second = mount('task/b');
    fireEvent.click(await within(first.slot.container).findByRole('button', { name: 'Mark task done' }));
    await waitFor(() => expect(first.completeTask).toHaveBeenCalledExactlyOnceWith({ taskId: 'a' }));
    expect(second.completeTask).not.toHaveBeenCalled();
    fireEvent.click(await within(second.slot.container).findByRole('button', { name: 'Snooze task' }));
    fireEvent.click(within(second.slot.container).getByRole('menuitem', { name: 'Forever' }));
    await waitFor(() => expect(second.snoozeTask).toHaveBeenCalledExactlyOnceWith({ taskId: 'b', until: null }));
  });
  it('withholds actions for an unknown task', async () => {
    const { slot } = mount('task/missing');
    await act(async () => {});
    expect(slot.queryByRole('button')).toBeNull();
  });
  it('keeps a pending old action from navigating a newer task route', async () => {
    let finish!: () => void;
    const complete = vi.fn(() => new Promise<null>(resolve => { finish = () => resolve(null); }));
    const { slot } = mount('task/a', complete);
    fireEvent.click(await slot.findByRole('button', { name: 'Mark task done' }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    slot.lifecycle.rerender(<MobileTaskHeader subPath="task/b" />);
    await act(async () => finish());
    expect(slot.inspection.navigateCalls).toHaveLength(0);
    expect(complete).toHaveBeenCalledExactlyOnceWith({ taskId: 'a' });
  });
  it('does not navigate after an operation outlives its header', async () => {
    let finish!: () => void;
    const complete = vi.fn(() => new Promise<null>(resolve => { finish = () => resolve(null); }));
    const { slot } = mount('task/a', complete);
    fireEvent.click(await slot.findByRole('button', { name: 'Mark task done' }));
    expect(slot.getByRole('button', { name: 'Mark task done' }).hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    slot.lifecycle.unmount();
    await act(async () => finish());
    expect(slot.inspection.navigateCalls).toHaveLength(0);
  });
});

describe('independent header failure audit', () => {
  it('keeps a failed action visible after refreshing the board', async () => {
    const { slot } = mount('task/a', vi.fn(async () => { throw new Error('Archive denied'); }));
    fireEvent.click(await slot.findByRole('button', { name: 'Mark task done' }));
    await act(async () => {});
    expect(slot.getByRole('alert').textContent).toContain('Archive denied');
  });
  it('does not keep actions disabled across a viewport transition during a write', async () => {
    const query = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('matchMedia', () => query);
    let finish!: () => void;
    const { slot } = mount('task/a', vi.fn(() => new Promise<null>(resolve => { finish = () => resolve(null); })));
    fireEvent.click(await slot.findByRole('button', { name: 'Mark task done' }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    const change = query.addEventListener.mock.calls[0]![1] as () => void;
    act(() => { query.matches = false; change(); });
    await act(async () => finish());
    act(() => { query.matches = true; change(); });
    expect((await slot.findByRole('button', { name: 'Mark task done' })).hasAttribute('disabled')).toBe(false);
  });
});
