import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { platform, type Visibility, type Work } from '../api';
import { AppShell, Icon, Modal } from '../components/AppShell';
import { VISIBILITY_LABEL, WorkCard, type CardAction } from '../components/WorkCard';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import './pages.css';

export const workHref = (w: Pick<Work, 'id' | 'projectId'>) => `/w/${encodeURIComponent(w.projectId ?? w.id)}`;

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function parseTags(s: string): string[] {
  return [...new Set(s.split(/[,，、\s]+/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean))].slice(0, 8);
}

/** Visibility + description + tags. Used from My works (and reusable by the workbench). */
export function PublishModal({ work, onClose, onDone }: { work: Work; onClose: () => void; onDone: (w: Work) => void }) {
  const [vis, setVis] = useState<Visibility>(work.visibility === 'private' ? 'public' : work.visibility);
  const [desc, setDesc] = useState(work.description);
  const [tags, setTags] = useState(work.tags.join('，'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const w = await platform.publishWork(work.id, { visibility: vis, description: desc.trim(), tags: parseTags(tags) });
      toast(vis === 'public' ? '已发布到社区' : vis === 'unlisted' ? '已设为仅链接可见' : '已设为私密');
      onDone(w);
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  const opts: Array<[Visibility, string]> = [
    ['public', '出现在社区，所有人可以查看、点赞和 Remix'],
    ['unlisted', '不出现在社区列表，拿到链接的人可以查看'],
    ['private', '只有你自己可见'],
  ];
  return (
    <Modal
      title={`发布设置 · ${work.title}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" form="publish-form" className="btn btn-primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </>
      }
    >
      <form id="publish-form" className="pg-form" onSubmit={submit}>
        {err && <div className="pg-alert" role="alert">{err}</div>}
        <fieldset className="pg-form" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="sr-only">可见性</legend>
          {opts.map(([v, hint]) => (
            <label key={v} className="pg-radio">
              <input type="radio" name="vis" value={v} checked={vis === v} onChange={() => setVis(v)} />
              <span>
                <strong>{VISIBILITY_LABEL[v]}</strong>
                <span className="pg-hint">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {vis !== 'private' && (
          <>
            <label className="field">
              <span>介绍</span>
              <textarea className="textarea" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="它解决什么问题？打印时有什么要注意的？" maxLength={2000} />
            </label>
            <label className="field">
              <span>标签</span>
              <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="支架，收纳盒（用逗号分隔，最多 8 个）" />
            </label>
          </>
        )}
      </form>
    </Modal>
  );
}

function RenameModal({ work, onClose, onDone }: { work: Work; onClose: () => void; onDone: (w: Work) => void }) {
  const [title, setTitle] = useState(work.title);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setErr('标题不能为空');
    setBusy(true);
    try {
      onDone(await platform.updateWork(work.id, { title: title.trim() }));
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="重命名"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" form="rename-form" className="btn btn-primary" disabled={busy}>保存</button>
        </>
      }
    >
      <form id="rename-form" onSubmit={submit}>
        <label className="field">
          <span>作品名称</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} aria-invalid={!!err} autoFocus onFocus={(e) => e.target.select()} />
          {err && <span className="pg-err">{err}</span>}
        </label>
      </form>
    </Modal>
  );
}

function DeleteModal({ work, onClose, onDone }: { work: Work; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      await platform.deleteWork(work.id);
      toast(`已删除“${work.title}”`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
      setBusy(false);
    }
  }
  return (
    <Modal
      title="删除作品？"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn btn-primary" style={{ background: 'var(--err)', borderColor: 'var(--err)' }} onClick={go} disabled={busy}>
            {busy ? '删除中…' : '删除'}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        “<strong>{work.title}</strong>”及其全部版本将被永久删除{work.visibility !== 'private' ? '，社区中的页面也会下线' : ''}。此操作无法撤销。
      </p>
    </Modal>
  );
}

type Dialog = { kind: 'publish' | 'rename' | 'delete'; work: Work } | null;

export default function MyWorks() {
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const dq = useDebounced(q.trim());
  const nav = useNavigate();
  const [works, setWorks] = useState<Work[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reload, setReload] = useState(0);
  const reqId = useRef(0);

  useEffect(() => {
    const id = ++reqId.current;
    setError('');
    setWorks(null);
    platform
      .listWorks({ q: dq || undefined })
      .then((p) => {
        if (id !== reqId.current) return;
        setWorks(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => id === reqId.current && setError(errMsg(e, '加载失败')));
  }, [dq, reload]);

  // Keep ?q= in the URL so the search survives reloads / back navigation.
  useEffect(() => {
    if ((sp.get('q') ?? '') === dq) return;
    const n = new URLSearchParams(sp);
    if (dq) n.set('q', dq);
    else n.delete('q');
    setSp(n, { replace: true });
  }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await platform.listWorks({ q: dq || undefined, cursor });
      setWorks((w) => [...(w ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  const replace = useCallback((w: Work) => setWorks((ws) => ws?.map((x) => (x.id === w.id ? w : x)) ?? null), []);

  const actions = (w: Work): CardAction[] => [
    { label: '打开', onSelect: () => nav(workHref(w)) },
    { label: '重命名', onSelect: () => setDialog({ kind: 'rename', work: w }) },
    {
      label: '复制',
      onSelect: async () => {
        try {
          const c = await platform.duplicateWork(w.id);
          setWorks((ws) => [c, ...(ws ?? [])]);
          toast(`已复制为“${c.title}”`);
        } catch (e) {
          toast(errMsg(e), 'error');
        }
      },
    },
    ...(w.visibility !== 'private' ? [{ label: '查看社区页面', onSelect: () => nav(`/community/${encodeURIComponent(w.id)}`) }] : []),
    { label: w.visibility === 'private' ? '设为公开…' : '发布设置 / 设为私密…', onSelect: () => setDialog({ kind: 'publish', work: w }) },
    { label: '删除', danger: true, onSelect: () => setDialog({ kind: 'delete', work: w }) },
  ];

  return (
    <AppShell title="我的作品">
      <div className="pg-head">
        <h1>我的作品</h1>
        <Link to="/new" className="btn btn-primary">
          <Icon name="plus" /> 新建零件
        </Link>
      </div>
      <div className="pg-toolbar">
        <div className="pg-search" role="search">
          <Icon name="search" />
          <label className="sr-only" htmlFor="mw-q">搜索我的作品</label>
          <input id="mw-q" className="input" type="search" placeholder="搜索标题、标签…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      {error ? (
        <div className="empty pg-empty">
          <p className="pg-error">{error}</p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
        </div>
      ) : works === null ? (
        <div className="pg-grid" aria-busy="true" aria-label="加载中">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="pg-skel" />)}
        </div>
      ) : works.length === 0 ? (
        dq ? (
          <div className="empty pg-empty">
            <h2>没有找到“{dq}”</h2>
            <button className="btn" onClick={() => setQ('')}>清除搜索</button>
          </div>
        ) : (
          <div className="empty pg-empty">
            <svg viewBox="0 0 24 24" width="48" height="48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="M12 2 21 7v10l-9 5-9-5V7zM12 12l9-5M12 12v10M12 12 3 7" /></svg>
            <h2>还没有作品</h2>
            <p style={{ margin: 0 }}>描述你想做的东西，forma 会帮你建模、检查可打印性并导出。</p>
            <Link to="/new" className="btn btn-primary">新建第一个零件</Link>
            <Link to="/community" className="btn btn-ghost">去社区看看</Link>
          </div>
        )
      ) : (
        <>
          <div className="pg-grid">
            {works.map((w) => (
              <WorkCard key={w.id} work={w} href={workHref(w)} showVisibility actions={actions(w)} />
            ))}
          </div>
          {cursor && (
            <div className="pg-more">
              <button className="btn" onClick={more} disabled={loadingMore}>{loadingMore ? '加载中…' : '加载更多'}</button>
            </div>
          )}
        </>
      )}

      {dialog?.kind === 'publish' && (
        <PublishModal work={dialog.work} onClose={() => setDialog(null)} onDone={(w) => { replace(w); setDialog(null); }} />
      )}
      {dialog?.kind === 'rename' && (
        <RenameModal work={dialog.work} onClose={() => setDialog(null)} onDone={(w) => { replace(w); setDialog(null); toast('已重命名'); }} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteModal
          work={dialog.work}
          onClose={() => setDialog(null)}
          onDone={() => {
            const id = dialog.work.id;
            setWorks((ws) => ws?.filter((x) => x.id !== id) ?? null);
            setDialog(null);
          }}
        />
      )}
    </AppShell>
  );
}
