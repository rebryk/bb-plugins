import { useEffect, useRef, useState, useCallback } from 'react';
import { experimental_Icon as Icon, useBbNavigate, useRpc, useRealtime } from '@get-bb/plugin-sdk/app';
import type { PluginNavPanelProps } from '@get-bb/plugin-sdk/app';
import { CHANGED, type Task, type rpcContract } from './shared';

export function taskFromPath(path: string): string | null {
  const match = /^task\/([^/]+)$/.exec(path);
  if (!match) return null;
  try { return decodeURIComponent(match[1]!); } catch { return null; }
}

// Header and body are siblings. Use their shared viewport, never a global
// selected-task store or a DOM lookup into another pane.
export function MobileTaskHeader({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 650px)').matches);
  const [task, setTask] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const taskId = taskFromPath(subPath);
  const current = useRef(subPath); current.current = subPath;
  const generation = useRef(0);
  const pending = useRef(false);
  const again = useRef(false);
  const refresh = useCallback(function read() {
    if (!mobile || !taskId) return;
    if (pending.current) { again.current = true; return; }
    pending.current = true;
    const token = generation.current;
    void rpc.call('board', null).then(board => {
      if (token === generation.current) { setTask(board.tasks.find(item => item.id === taskId && item.state !== 'done' && item.state !== 'snoozed') ?? null); setReadError(''); }
    }, () => { if (token === generation.current) { setTask(null); setReadError('Task actions unavailable'); } }).finally(() => {
      if (token !== generation.current) return;
      pending.current = false;
      if (again.current) { again.current = false; read(); }
    });
  }, [mobile, taskId, rpc]);
  useRealtime(CHANGED, refresh);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 650px)');
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update); update();
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    setTask(null); setMenu(false); setError(''); setReadError(''); refresh();
    return () => { generation.current++; pending.current = false; again.current = false; };
  }, [refresh]);
  const active = mobile && task?.id === taskId ? task : null;
  const perform = async (until?: number | null) => {
    if (!active || busy) return;
    const origin = subPath;
    const token = generation.current;
    setBusy(true); setMenu(false); setError('');
    try {
      if (until === undefined) await rpc.call('completeTask', { taskId: active.id });
      else await rpc.call('snoozeTask', { taskId: active.id, until });
      if (generation.current === token && current.current === origin) navigate.toPluginPanel('board', { replace: true });
    } catch (cause) { if (generation.current === token) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (mounted.current) setBusy(false); if (generation.current === token) refresh(); }
  };
  if (!mobile) return null;
  return <div className="fa-mobile-header" onKeyDown={event => { if (event.key === 'Escape') setMenu(false); }}>
    {active && <><button type="button" disabled={busy} aria-label="Snooze task" title="Snooze" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(value => !value)}><Icon name="Clock" /></button><button type="button" disabled={busy} aria-label="Mark task done" title="Mark done" onClick={() => void perform()}><Icon name="Check" /></button></>}
    {menu && active && <div className="fa-mobile-snooze" role="menu" aria-label="Snooze until">{[
      ['Later today', Date.now() + 3 * 3600000],
      ['Tomorrow', new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1, 9).getTime()],
      ['Forever', null],
    ].map(([label, until]) => <button role="menuitem" key={String(label)} disabled={busy} onClick={() => void perform(until as number | null)}>{label}</button>)}</div>}
    {(error || readError) && <span role="alert" className="fa-mobile-action-error">{error || readError}</span>}
  </div>;
}
