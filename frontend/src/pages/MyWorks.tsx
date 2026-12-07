import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { platform, type VersionMeta, type Work, type WorkDetail } from '../api';
import type { WorkSort } from '../api/client';
import { AppShell, Icon, Modal } from '../components/AppShell';
import { Thumb, timeAgo, WorkCard, type CardAction } from '../components/WorkCard';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { PublishDialog } from './PublishDialog';
import './pages.css';

export { parseTags } from './PublishDialog';

export const workHref = (w: Pick<Work, 'id'>) => `/w/${encodeURIComponent(w.id)}`;

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function exportWork(w: Pick<Work, 'id' | 'title'>, versionId?: string) {
  try {
    const { blob, filename } = await platform.exportWork(w.id, versionId);
    downloadBlob(blob, filename);
    toast(`已导出 ${filename}`);
  } catch (e) {
    toast(errMsg(e, '导出失败'), 'error');
  }
}

const isPublished = (w: Work) => w.visibility !== 'private' && !!w.publishedVersionId;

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
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} aria-invalid={!!err} autoFocus onFocus={(e) => e.target.select()} />
          {err && <span className="pg-err">{err}</span>}
        </label>
      </form>
    </Modal>
  );
}

function DeleteForeverModal({ work, onClose, onDone }: { work: Work; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      await platform.deleteWorkPermanently(work.id);
      toast(`已永久删除“${work.title}”`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
      setBusy(false);
    }
  }
  return (
    <Modal
      title="永久删除？"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn btn-primary pg-btn-danger" onClick={go} disabled={busy}>
            {busy ? '删除中…' : '永久删除'}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        “<strong>{work.title}</strong>”及其全部版本和文件将被永久删除，社区里的评论、点赞也会一起消失。此操作无法撤销。
      </p>
    </Modal>
  );
}

/** Version history of a work: newest first, restore copies an old version as a new one. */
export function VersionsModal({ work, onClose, onChanged }: { work: Work; onClose: () => void; onChanged: (w: WorkDetail) => void }) {
  const [items, setItems] = useState<VersionMeta[] | null>(null);
  const [current, setCurrent] = useState(work.currentVersionId);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const nav = useNavigate();

  useEffect(() => {
    let live = true;
    platform
      .listVersions(work.id)
      .then((v) => live && setItems(v))
      .catch((e) => live && setErr(errMsg(e, '加载失败')));
    return () => {
      live = false;
    };
  }, [work.id, reload]);

  async function restore(v: VersionMeta) {
    setBusy(v.id);
    try {
      const nv = await platform.restoreVersion(work.id, v.id);
      toast(`已将 v${v.number} 恢复为新版本 v${nv.number}`);
      setCurrent(nv.id);
      setReload((n) => n + 1);
      onChanged(await platform.getWork(work.id));
    } catch (e) {
      toast(errMsg(e, '恢复失败'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title={`版本历史 · ${work.title}`} onClose={onClose} wide footer={<button type="button" className="btn" onClick={onClose}>关闭</button>}>
      {err ? (
        <div className="pg-alert" role="alert">{err}</div>
      ) : items === null ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /> 加载中…</div>
      ) : items.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>还没有保存过版本。在工作台点“保存版本”即可留下一个快照。</p>
      ) : (
        <ol className="pg-versions">
          {items.map((v) => (
            <li key={v.id} className="pg-version">
              <Thumb work={{ id: v.id, thumbnailUrl: v.thumbnailUrl }} className="pg-version-thumb" priv />
              <div className="pg-version-info">
                <div className="pg-version-title">
                  <strong>v{v.number}</strong>
                  {v.id === current && <span className="chip chip-accent">当前</span>}
                  {v.id === work.publishedVersionId && <span className="chip chip-ok">已发布</span>}
                </div>
                {v.message && <div className="pg-version-msg">{v.message}</div>}
                <time className="pg-hint" dateTime={v.createdAt}>{timeAgo(v.createdAt)}</time>
              </div>
              <div className="pg-version-actions">
                {v.id !== current && (
                  <button type="button" className="btn btn-sm" onClick={() => restore(v)} disabled={!!busy}>
                    {busy === v.id ? '恢复中…' : '恢复'}
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => exportWork(work, v.id)} aria-label={`导出 v${v.number}`} title="导出 .forma.json">
                  <Icon name="download" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {items && items.length > 0 && (
        <p className="pg-hint" style={{ margin: 0 }}>
          恢复会把旧版本复制成最新版本，历史记录不会被改写。
          <button type="button" className="pg-inline-link" onClick={() => nav(workHref(work))}>在工作台打开</button>
        </p>
      )}
    </Modal>
  );
}

type Dialog = { kind: 'publish' | 'rename' | 'delete' | 'versions'; work: Work } | null;
const SORTS: Array<[WorkSort, string]> = [['updated', '最近更新'], ['created', '最近创建'], ['title', '按标题']];

export default function MyWorks() {
  const [sp, setSp] = useSearchParams();
  const trash = sp.get('view') === 'trash';
  const sortParam = sp.get('sort');
  const sort: WorkSort = sortParam === 'created' || sortParam === 'title' ? sortParam : 'updated';
  const [q, setQ] = useState(sp.get('q') ?? '');
  const dq = useDebounced(q.trim());
  const nav = useNavigate();
  const [works, setWorks] = useState<Work[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reload, setReload] = useState(0);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);

  const update = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };

  const query = { q: dq || undefined, sort, trash: trash || undefined };
  useEffect(() => {
    const id = ++reqId.current;
    setError('');
    setWorks(null);
    platform
      .listWorks(query)
      .then((p) => {
        if (id !== reqId.current) return;
        setWorks(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => id === reqId.current && setError(errMsg(e, '加载失败')));
  }, [dq, sort, trash, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep ?q= in the URL so the search survives reloads / back navigation.
  useEffect(() => {
    if ((sp.get('q') ?? '') !== dq) update('q', dq);
  }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await platform.listWorks({ ...query, cursor });
      setWorks((w) => [...(w ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  const replace = (w: Work) => setWorks((ws) => ws?.map((x) => (x.id === w.id ? w : x)) ?? null);
  const drop = (id: string) => setWorks((ws) => ws?.filter((x) => x.id !== id) ?? null);

  async function run(label: string, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      toast(errMsg(e, `${label}失败`), 'error');
    }
  }

  const actions = (w: Work): CardAction[] => [
    { label: '打开', onSelect: () => nav(workHref(w)) },
    { label: '重命名', onSelect: () => setDialog({ kind: 'rename', work: w }) },
    {
      label: '复制',
      onSelect: () =>
        run('复制', async () => {
          const c = await platform.duplicateWork(w.id);
          setWorks((ws) => [c, ...(ws ?? [])]);
          toast(`已复制为“${c.title}”`);
        }),
    },
    { label: '版本历史', onSelect: () => setDialog({ kind: 'versions', work: w }) },
    { label: '导出 .forma.json', onSelect: () => void exportWork(w) },
    ...(isPublished(w) ? [{ label: '查看社区页面', onSelect: () => nav(`/community/${encodeURIComponent(w.id)}`) }] : []),
    { label: isPublished(w) ? '发布设置…' : '发布到社区…', onSelect: () => setDialog({ kind: 'publish', work: w }) },
    ...(isPublished(w)
      ? [
          {
            label: '取消发布',
            onSelect: () =>
              run('取消发布', async () => {
                replace(await platform.unpublishWork(w.id));
                toast('已取消发布，作品恢复为私密');
              }),
          },
        ]
      : []),
    {
      label: '移入回收站',
      danger: true,
      onSelect: () =>
        run('删除', async () => {
          await platform.trashWork(w.id);
          drop(w.id);
          toast(`“${w.title}”已移入回收站`);
        }),
    },
  ];

  const restore = (w: Work) =>
    run('恢复', async () => {
      await platform.restoreWork(w.id);
      drop(w.id);
      toast(`已恢复“${w.title}”`);
    });

  async function onImport(file: File | undefined) {
    if (!file) return;
    setImporting(true);
    try {
      let bundle: unknown;
      try {
        bundle = JSON.parse(await file.text());
      } catch {
        throw new Error('文件不是有效的 JSON，请选择 .forma.json 文件');
      }
      const w = await platform.importWork(bundle);
      toast(`已导入“${w.title}”`);
      if (trash) update('view', '');
      else setWorks((ws) => [w, ...(ws ?? [])]);
    } catch (e) {
      toast(errMsg(e, '导入失败'), 'error');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <AppShell title={trash ? '回收站' : '我的作品'}>
      <div className="pg-head">
        <h1>{trash ? '回收站' : '我的作品'}</h1>
        <div className="pg-head-actions">
          <input ref={fileRef} type="file" accept=".json,application/json" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => onImport(e.target.files?.[0])} />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={importing}>
            <Icon name="upload" /> {importing ? '导入中…' : '导入'}
          </button>
          <Link to="/new" className="btn btn-primary">
            <Icon name="plus" /> 新建零件
          </Link>
        </div>
      </div>
      <div className="pg-toolbar">
        <div className="pg-seg" role="group" aria-label="视图">
          <button type="button" aria-pressed={!trash} onClick={() => update('view', '')}>全部作品</button>
          <button type="button" aria-pressed={trash} onClick={() => update('view', 'trash')}>
            <Icon name="trash" size={14} /> 回收站
          </button>
        </div>
        <div className="pg-search" role="search">
          <Icon name="search" />
          <label className="sr-only" htmlFor="mw-q">搜索我的作品</label>
          <input id="mw-q" className="input" type="search" placeholder="搜索标题、标签…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="pg-sort">
          <span className="sr-only">排序</span>
          <select className="select input" value={sort} onChange={(e) => update('sort', e.target.value === 'updated' ? '' : e.target.value)}>
            {SORTS.map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </label>
      </div>
      {trash && <p className="pg-hint" style={{ marginTop: -6 }}>回收站里的作品不会出现在社区，可以随时恢复。永久删除后无法找回。</p>}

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
        ) : trash ? (
          <div className="empty pg-empty">
            <Icon name="trash" size={40} />
            <h2>回收站是空的</h2>
            <button className="btn" onClick={() => update('view', '')}>返回我的作品</button>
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
            {works.map((w) =>
              trash ? (
                <WorkCard
                  key={w.id}
                  work={w}
                  note={w.deletedAt ? `${timeAgo(w.deletedAt)}删除` : undefined}
                  footer={
                    <>
                      <button type="button" className="btn" onClick={() => restore(w)}>恢复</button>
                      <button type="button" className="btn pg-btn-danger-ghost" onClick={() => setDialog({ kind: 'delete', work: w })}>永久删除</button>
                    </>
                  }
                />
              ) : (
                <WorkCard key={w.id} work={w} href={workHref(w)} showVisibility actions={actions(w)} />
              ),
            )}
          </div>
          {cursor && (
            <div className="pg-more">
              <button className="btn" onClick={more} disabled={loadingMore}>{loadingMore ? '加载中…' : '加载更多'}</button>
            </div>
          )}
        </>
      )}

      {dialog?.kind === 'publish' && <PublishDialog workId={dialog.work.id} onClose={() => setDialog(null)} onDone={replace} />}
      {dialog?.kind === 'versions' && <VersionsModal work={dialog.work} onClose={() => setDialog(null)} onChanged={replace} />}
      {dialog?.kind === 'rename' && (
        <RenameModal work={dialog.work} onClose={() => setDialog(null)} onDone={(w) => { replace(w); setDialog(null); toast('已重命名'); }} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteForeverModal
          work={dialog.work}
          onClose={() => setDialog(null)}
          onDone={() => {
            drop(dialog.work.id);
            setDialog(null);
          }}
        />
      )}
    </AppShell>
  );
}
