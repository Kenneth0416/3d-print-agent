import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError,
  licenseName,
  platform,
  REPORT_REASONS,
  workbench,
  type Comment,
  type CommunityWorkDetail,
  type GalleryItem,
  type MaterialInfo,
  type PrinterInfo,
  type ReportReason,
  type ReportTargetType,
} from '../api';
import { AppShell, Avatar, Icon, Modal } from '../components/AppShell';
import { Thumb, WorkCard, fmtBytes, fmtCount, fmtMinutes, timeAgo, VISIBILITY_LABEL } from '../components/WorkCard';
import { canModerate, useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { workHref } from './MyWorks';
import { PublishDialog } from './PublishDialog';
import NotFound from './NotFound';
import './pages.css';

const TARGET_LABEL: Record<ReportTargetType, string> = { work: '作品', comment: '评论', user: '用户' };

export function ReportModal({ targetType, targetId, onClose }: { targetType: ReportTargetType; targetId: string; onClose: () => void }) {
  const [reason, setReason] = useState<ReportReason>('copyright');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (reason === 'other' && !details.trim()) return setErr('请简单说明原因');
    setBusy(true);
    try {
      await platform.report({ targetType, targetId, reason, details: details.trim() || undefined });
      toast('已收到举报，我们会尽快处理');
      onClose();
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code === 'already_reported') {
        toast(e2.message);
        onClose();
        return;
      }
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`举报${TARGET_LABEL[targetType]}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" form="report-form" className="btn btn-primary" disabled={busy}>提交</button>
        </>
      }
    >
      <form id="report-form" className="pg-form" onSubmit={submit}>
        {err && <div className="pg-alert" role="alert">{err}</div>}
        <fieldset className="pg-fieldset">
          <legend className="sr-only">举报原因</legend>
          {REPORT_REASONS.map((r) => (
            <label key={r.id} className="pg-radio">
              <input type="radio" name="reason" checked={reason === r.id} onChange={() => setReason(r.id)} />
              <span>{r.label}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          <span>补充说明{reason === 'other' ? '' : '（可选）'}</span>
          <textarea className="textarea" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} />
        </label>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// comments: top-level comments in time order, each with one level of replies

function Composer({
  placeholder,
  initial = '',
  submitLabel,
  onSubmit,
  onCancel,
  autoFocus,
  id,
}: {
  placeholder: string;
  initial?: string;
  submitLabel: string;
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
  autoFocus?: boolean;
  id: string;
}) {
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    const ok = await onSubmit(body.trim());
    setBusy(false);
    if (ok) setBody('');
  }
  return (
    <form className="pg-composer" onSubmit={submit}>
      <label className="sr-only" htmlFor={id}>{placeholder}</label>
      <textarea
        id={id}
        className="textarea"
        placeholder={placeholder}
        value={body}
        maxLength={2000}
        autoFocus={autoFocus}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
          if (e.key === 'Escape' && onCancel) onCancel();
        }}
      />
      <div className="pg-composer-foot">
        {body.length > 1800 && <span className="pg-hint">{body.length} / 2000</span>}
        {onCancel && <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>取消</button>}
        <button className="btn btn-primary" disabled={busy || !body.trim()}>{busy ? '发送中…' : submitLabel}</button>
      </div>
    </form>
  );
}

function CommentItem({
  c,
  canModerateHere,
  onReply,
  onChanged,
  onDeleted,
  onReport,
}: {
  c: Comment;
  canModerateHere: boolean;
  onReply?: () => void;
  onChanged: (c: Comment) => void;
  onDeleted: (id: string) => void;
  onReport?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (c.deleted || c.hidden)
    return (
      <div className="pg-comment pg-comment-gone">
        <span className="pg-comment-ph" aria-hidden="true" />
        <p className="muted">{c.deleted ? '该评论已删除' : '该评论已被隐藏'}</p>
      </div>
    );
  const a = c.author;
  const del = async () => {
    if (!confirm('删除这条评论？')) return;
    try {
      await platform.deleteComment(c.id);
      onDeleted(c.id);
    } catch (e) {
      toast(errMsg(e, '删除失败'), 'error');
    }
  };
  return (
    <div className="pg-comment">
      <Avatar name={a?.displayName || a?.handle || '?'} url={a?.avatarUrl} size={32} />
      <div className="pg-comment-body">
        <div className="pg-comment-meta">
          {a ? <Link to={`/u/${a.handle}`}>{a.displayName}</Link> : <span>已注销用户</span>}
          <time className="pg-hint" dateTime={c.createdAt}>{timeAgo(c.createdAt)}</time>
          {c.editedAt && <span className="pg-hint">（已编辑）</span>}
        </div>
        {editing ? (
          <Composer
            id={`edit-${c.id}`}
            placeholder="编辑评论"
            initial={c.body}
            submitLabel="保存"
            autoFocus
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              try {
                onChanged(await platform.editComment(c.id, body));
                setEditing(false);
                return true;
              } catch (e) {
                toast(errMsg(e, '保存失败'), 'error');
                return false;
              }
            }}
          />
        ) : (
          <p>{c.body}</p>
        )}
        {!editing && (
          <div className="pg-comment-actions">
            {onReply && (
              <button type="button" className="pg-linkbtn" onClick={onReply}>
                <Icon name="reply" size={13} /> 回复
              </button>
            )}
            {c.canEdit && (
              <button type="button" className="pg-linkbtn" onClick={() => setEditing(true)}>编辑</button>
            )}
            {(c.canEdit || canModerateHere) && (
              <button type="button" className="pg-linkbtn" onClick={del}>删除</button>
            )}
            {onReport && !c.canEdit && (
              <button type="button" className="pg-linkbtn pg-linkbtn-danger" onClick={onReport}>举报</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Comments({ workId, count, isOwner, onCount }: { workId: string; count: number; isOwner: boolean; onCount: (delta: number) => void }) {
  const user = useAuth((s) => s.user);
  const loc = useLocation();
  const nav = useNavigate();
  const [items, setItems] = useState<Comment[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<{ root: string; mention?: string } | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const loginHref = `/login?next=${encodeURIComponent(loc.pathname)}`;

  useEffect(() => {
    setItems(null);
    platform
      .listComments(workId)
      .then((p) => {
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch(() => setItems([]));
  }, [workId, user?.id]);

  async function more() {
    if (!cursor) return;
    const p = await platform.listComments(workId, cursor).catch(() => null);
    if (!p) return;
    setItems((xs) => [...(xs ?? []), ...p.items]);
    setCursor(p.nextCursor);
  }

  const threads = useMemo(() => {
    const top = (items ?? []).filter((c) => !c.parentId);
    const replies = new Map<string, Comment[]>();
    for (const c of items ?? []) if (c.parentId) replies.set(c.parentId, [...(replies.get(c.parentId) ?? []), c]);
    // A thread whose root was deleted and has no replies is just noise.
    return top.filter((t) => !t.deleted || replies.has(t.id)).map((t) => ({ root: t, replies: replies.get(t.id) ?? [] }));
  }, [items]);

  async function post(body: string, parentId?: string) {
    try {
      const c = await platform.addComment(workId, body, parentId);
      setItems((xs) => [...(xs ?? []), c]);
      onCount(1);
      if (parentId) setReplyTo(null);
      return true;
    } catch (e) {
      toast(errMsg(e, '发表失败'), 'error');
      return false;
    }
  }

  // PATCH /comments/:cid returns only {id, body, editedAt}: merge it into the existing comment.
  const changed = (c: Comment) => setItems((xs) => xs?.map((x) => (x.id === c.id ? { ...x, ...c } : x)) ?? null);
  const deleted = (id: string) => {
    setItems((xs) => xs?.map((x) => (x.id === id ? { ...x, deleted: true, body: '' } : x)) ?? null);
    onCount(-1);
  };
  const modHere = isOwner || canModerate(user?.role);
  const reply = (root: string, mention?: string) => () => (user ? setReplyTo({ root, mention }) : nav(loginHref));
  const reportFn = (id: string) => (user ? () => setReport(id) : undefined);

  return (
    <section className="pg-section" aria-labelledby="cm-title">
      <h2 id="cm-title">评论 <span className="muted">{count}</span></h2>
      {user ? (
        <Composer id="cm-new" placeholder="分享你的打印经验或改进建议…" submitLabel="发表评论" onSubmit={(b) => post(b)} />
      ) : (
        <p className="pg-note">
          <Link to={loginHref}>登录</Link> 后参与讨论
        </p>
      )}
      {items === null ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /></div>
      ) : threads.length === 0 ? (
        <p className="muted">还没有评论，来说第一句吧。</p>
      ) : (
        <ul className="pg-comments">
          {threads.map(({ root, replies }) => (
            <li key={root.id} className="pg-thread">
              <CommentItem c={root} canModerateHere={modHere} onReply={root.deleted ? undefined : reply(root.id)} onChanged={changed} onDeleted={deleted} onReport={reportFn(root.id)} />
              {(replies.length > 0 || replyTo?.root === root.id) && (
                <ul className="pg-replies">
                  {replies.map((r) => (
                    <li key={r.id}>
                      <CommentItem
                        c={r}
                        canModerateHere={modHere}
                        onReply={reply(root.id, r.author?.handle)}
                        onChanged={changed}
                        onDeleted={deleted}
                        onReport={reportFn(r.id)}
                      />
                    </li>
                  ))}
                  {replyTo?.root === root.id && (
                    <li className="pg-reply-composer">
                      <Composer
                        key={`${root.id}-${replyTo.mention ?? ''}`}
                        id={`reply-${root.id}`}
                        placeholder={`回复 ${root.author?.displayName ?? ''}`}
                        initial={replyTo.mention ? `@${replyTo.mention} ` : ''}
                        submitLabel="回复"
                        autoFocus
                        onCancel={() => setReplyTo(null)}
                        onSubmit={(b) => post(b, root.id)}
                      />
                    </li>
                  )}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="pg-more"><button className="btn" onClick={more}>更多评论</button></div>
      )}
      {report && <ReportModal targetType="comment" targetId={report} onClose={() => setReport(null)} />}
    </section>
  );
}

function Remixes({ workId }: { workId: string }) {
  const [items, setItems] = useState<GalleryItem[] | null>(null);
  useEffect(() => {
    platform
      .listRemixes(workId)
      .then((p) => setItems(p.items))
      .catch(() => setItems([]));
  }, [workId]);
  if (!items?.length) return null;
  return (
    <section className="pg-section pg-section-wide" aria-labelledby="rx-title">
      <h2 id="rx-title">Remix 作品 <span className="muted">{items.length}</span></h2>
      <div className="pg-grid">
        {items.slice(0, 8).map((w) => (
          <WorkCard key={w.id} work={w} href={`/community/${encodeURIComponent(w.id)}`} />
        ))}
      </div>
    </section>
  );
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

export default function CommunityWork() {
  const { id = '' } = useParams();
  const user = useAuth((s) => s.user);
  const nav = useNavigate();
  const loc = useLocation();
  const [w, setW] = useState<CommunityWorkDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'like' | 'fav' | 'remix' | null>(null);
  const [dialog, setDialog] = useState<'report' | 'publish' | null>(null);
  const [names, setNames] = useState<{ printers: PrinterInfo[]; materials: MaterialInfo[] } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setW(null);
    setMissing(false);
    setError('');
    platform
      .getCommunityWork(id)
      .then(setW)
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setMissing(true) : setError(errMsg(e, '加载失败'))));
  }, [id, user?.id, reload]);

  useEffect(() => {
    workbench.printers().then(setNames).catch(() => undefined);
  }, []);

  if (missing) return <NotFound what="作品" />;

  const needLogin = () => nav(`/login?next=${encodeURIComponent(loc.pathname)}`);
  const liked = !!w?.viewer?.liked;
  const favorited = !!w?.viewer?.favorited;
  const isOwner = !!w?.viewer?.isOwner;

  async function toggleLike() {
    if (!w) return;
    if (!user) return needLogin();
    const on = !liked;
    const prev = w;
    setW({ ...w, viewer: { ...w.viewer!, liked: on }, stats: { ...w.stats, likes: w.stats.likes + (on ? 1 : -1) } });
    setBusy('like');
    try {
      const r = await platform.like(w.id, on);
      setW((x) => (x ? { ...x, viewer: x.viewer && { ...x.viewer, liked: r.liked }, stats: { ...x.stats, likes: r.count } } : x));
    } catch (e) {
      setW(prev);
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function toggleFav() {
    if (!w) return;
    if (!user) return needLogin();
    const on = !favorited;
    const prev = w;
    setW({ ...w, viewer: { ...w.viewer!, favorited: on }, stats: { ...w.stats, favorites: w.stats.favorites + (on ? 1 : -1) } });
    setBusy('fav');
    try {
      const r = await platform.favorite(w.id, on);
      setW((x) => (x ? { ...x, viewer: x.viewer && { ...x.viewer, favorited: r.favorited }, stats: { ...x.stats, favorites: r.count } } : x));
      toast(on ? '已加入收藏' : '已取消收藏');
    } catch (e) {
      setW(prev);
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function remix() {
    if (!w) return;
    if (!user) return needLogin();
    setBusy('remix');
    try {
      const mine = await platform.remix(w.id);
      toast('已 Remix 到我的作品');
      nav(workHref(mine));
    } catch (e) {
      toast(errMsg(e, 'Remix 失败'), 'error');
      setBusy(null);
    }
  }

  async function share() {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: w?.title, url });
      else {
        await navigator.clipboard.writeText(url);
        toast('链接已复制');
      }
    } catch {
      /* cancelled */
    }
  }

  const pv = w?.publishedVersion ?? null;
  const spec = pv?.spec ?? {};
  const printerId = str(spec.printer);
  const materialId = str(spec.material);
  const printerName = printerId ? names?.printers.find((p) => p.id === printerId)?.name ?? printerId : null;
  const materialName = materialId ? names?.materials.find((m) => m.id === materialId)?.name ?? materialId.toUpperCase() : null;
  const st = (spec.stats ?? null) as { grams?: number; printMinutes?: number } | null;
  const params = pv ? Object.entries(pv.params ?? {}).filter(([, v]) => ['number', 'string', 'boolean'].includes(typeof v)) : [];
  const files = pv?.files.filter((f) => f.kind !== 'thumbnail' && f.url) ?? [];

  return (
    <AppShell title={w?.title ?? '作品'}>
      <nav className="pg-hint pg-crumbs" aria-label="面包屑">
        <Link to="/community">社区</Link> / <span>{w?.title ?? '…'}</span>
      </nav>
      {error ? (
        <div className="empty pg-empty">
          <p className="pg-error">{error}</p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
        </div>
      ) : !w ? (
        <div className="pg-detail" aria-busy="true">
          <div className="pg-skel" style={{ aspectRatio: '4 / 3' }} />
          <div className="pg-side"><div className="pg-skel" style={{ aspectRatio: '3 / 2' }} /></div>
        </div>
      ) : (
        <>
          <div className="pg-detail">
            <div className="pg-detail-main">
              <div className="pg-preview">
                <Thumb work={w} />
              </div>
            </div>
            <aside className="pg-side">
              <div>
                {w.visibility !== 'public' && <span className="chip chip-accent" style={{ marginBottom: 6 }}>{VISIBILITY_LABEL[w.visibility]}</span>}
                <h1>{w.title}</h1>
                {w.remixedFrom && (
                  <div className="pg-remixof">
                    <Icon name="remix" size={12} /> Remix 自 <Link to={`/community/${encodeURIComponent(w.remixedFrom.workId)}`}>{w.remixedFrom.title}</Link> ·{' '}
                    <Link to={`/u/${w.remixedFrom.authorHandle}`}>@{w.remixedFrom.authorHandle}</Link>
                  </div>
                )}
              </div>
              <div className="pg-row">
                <Link to={`/u/${w.author.handle}`} className="pg-owner">
                  <Avatar name={w.author.displayName || w.author.handle} url={w.author.avatarUrl} size={32} />
                  <span>
                    {w.author.displayName}
                    <span className="pg-hint" style={{ display: 'block', fontWeight: 400 }}>
                      {w.publishedAt ? `发布于 ${timeAgo(w.publishedAt)}` : `@${w.author.handle}`}
                    </span>
                  </span>
                </Link>
              </div>
              <div className="pg-actions">
                {isOwner ? (
                  <>
                    <Link to={workHref(w)} className="btn btn-primary">在工作台打开</Link>
                    <button type="button" className="btn" onClick={() => setDialog('publish')}>发布设置</button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={remix}
                    disabled={busy === 'remix' || !w.allowRemix}
                    title={w.allowRemix ? undefined : '作者未允许 Remix'}
                  >
                    <Icon name="remix" /> {!w.allowRemix ? '作者未允许 Remix' : busy === 'remix' ? '正在复制…' : 'Remix 到我的作品'}
                  </button>
                )}
                <button type="button" className="btn pg-toggle pg-like" aria-pressed={liked} onClick={toggleLike} disabled={busy === 'like'} aria-label={`点赞，${w.stats.likes} 人已赞`}>
                  <Icon name="heart" fill={liked} /> {fmtCount(w.stats.likes)}
                </button>
                <button type="button" className="btn pg-toggle" aria-pressed={favorited} onClick={toggleFav} disabled={busy === 'fav'} aria-label={`收藏，${w.stats.favorites} 人已收藏`}>
                  <Icon name="star" fill={favorited} /> {fmtCount(w.stats.favorites)}
                </button>
                <button type="button" className="btn icon-btn pg-toggle" onClick={share} aria-label="分享链接">
                  <Icon name="link" />
                </button>
              </div>
              {w.description && <p className="pg-desc">{w.description}</p>}
              {w.tags.length > 0 && (
                <div className="pg-tags">
                  {w.tags.map((t) => (
                    <Link key={t} to={`/community?tag=${encodeURIComponent(t)}`} className="chip">#{t}</Link>
                  ))}
                </div>
              )}
              <dl className="pg-facts">
                <div><dt>许可协议</dt><dd title={w.license}>{licenseName(w.license)}</dd></div>
                <div><dt>版本</dt><dd>{pv ? `v${pv.number}` : '—'}</dd></div>
                <div><dt>打印机</dt><dd>{printerName ?? '不限'}</dd></div>
                <div><dt>材料</dt><dd>{materialName ?? '不限'}</dd></div>
                {st?.grams !== undefined && <div><dt>耗材</dt><dd>{st.grams} g</dd></div>}
                {st?.printMinutes !== undefined && <div><dt>打印时间</dt><dd>{fmtMinutes(st.printMinutes)}</dd></div>}
                <div><dt>浏览</dt><dd>{fmtCount(w.stats.views)}</dd></div>
                <div><dt>Remix</dt><dd>{fmtCount(w.stats.remixes)}</dd></div>
              </dl>
              {!isOwner && (
                <div>
                  <button type="button" className="pg-linkbtn pg-linkbtn-danger" onClick={() => (user ? setDialog('report') : needLogin())}>
                    <Icon name="flag" size={13} /> 举报作品
                  </button>
                </div>
              )}
            </aside>
          </div>

          {params.length > 0 && (
            <section className="pg-section" aria-labelledby="pr-title">
              <h2 id="pr-title">参数 <span className="pg-hint">Remix 后可在工作台调整</span></h2>
              <div className="card pg-params">
                {params.map(([k, v]) => (
                  <div key={k} className="pg-param">
                    <span className="mono">{k}</span>
                    <strong className="mono">{String(v)}</strong>
                  </div>
                ))}
              </div>
            </section>
          )}

          {files.length > 0 && (
            <section className="pg-section" aria-labelledby="fl-title">
              <h2 id="fl-title">文件</h2>
              <ul className="card pg-files">
                {files.map((f) => (
                  <li key={f.id}>
                    <a href={f.url} download={f.filename} className="pg-file">
                      <Icon name="download" />
                      <span className="pg-file-name">{f.filename}</span>
                      <span className="pg-hint">{f.kind.toUpperCase()} · {fmtBytes(f.size)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Comments
            workId={w.id}
            count={w.stats.comments}
            isOwner={isOwner}
            onCount={(d) => setW((x) => (x ? { ...x, stats: { ...x.stats, comments: Math.max(0, x.stats.comments + d) } } : x))}
          />
          <Remixes workId={w.id} />
        </>
      )}
      {dialog === 'report' && w && <ReportModal targetType="work" targetId={w.id} onClose={() => setDialog(null)} />}
      {dialog === 'publish' && w && <PublishDialog workId={w.id} onClose={() => setDialog(null)} onDone={(nw) => (nw.visibility === 'private' ? nav('/works') : setReload((n) => n + 1))} />}
    </AppShell>
  );
}
