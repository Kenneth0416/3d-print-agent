import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, platform, workbench, type Comment, type CommunityWork as CWork, type MaterialInfo, type PrinterInfo } from '../api';
import { AppShell, Avatar, Icon, Modal } from '../components/AppShell';
import { Thumb, fmtCount, fmtMinutes, timeAgo, VISIBILITY_LABEL } from '../components/WorkCard';
import { useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { workHref } from './MyWorks';
import NotFound from './NotFound';
import './pages.css';

const REASONS = ['侵权 / 盗用他人设计', '可能造成危险（武器、违禁品等）', '垃圾信息或广告', '内容不当', '其他'];

function ReportModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [reason, setReason] = useState(REASONS[0]);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (reason === '其他' && !detail.trim()) return setErr('请简单说明原因');
    setBusy(true);
    try {
      await platform.report(id, detail.trim() ? `${reason}：${detail.trim()}` : reason);
      toast('已收到举报，我们会尽快处理');
      onClose();
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="举报作品"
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
        <fieldset className="pg-form" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="sr-only">举报原因</legend>
          {REASONS.map((r) => (
            <label key={r} className="pg-radio">
              <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
              <span>{r}</span>
            </label>
          ))}
        </fieldset>
        <label className="field">
          <span>补充说明（可选）</span>
          <textarea className="textarea" rows={3} value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={500} />
        </label>
      </form>
    </Modal>
  );
}

function Comments({ id, count, onAdded }: { id: string; count: number; onAdded: () => void }) {
  const user = useAuth((s) => s.user);
  const loc = useLocation();
  const [items, setItems] = useState<Comment[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setItems(null);
    platform
      .listComments(id)
      .then((p) => {
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch(() => setItems([]));
  }, [id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      const c = await platform.addComment(id, body.trim());
      setItems((xs) => [c, ...(xs ?? [])]);
      setBody('');
      onAdded();
    } catch (e2) {
      toast(errMsg(e2, '发表失败'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function more() {
    if (!cursor) return;
    const p = await platform.listComments(id, cursor).catch(() => null);
    if (!p) return;
    setItems((xs) => [...(xs ?? []), ...p.items]);
    setCursor(p.nextCursor);
  }

  return (
    <section className="pg-section" aria-labelledby="cm-title">
      <h2 id="cm-title">评论 <span className="muted">{count}</span></h2>
      {user ? (
        <form className="pg-composer" onSubmit={submit}>
          <label className="sr-only" htmlFor="cm-body">写评论</label>
          <textarea
            id="cm-body"
            className="textarea"
            placeholder="分享你的打印经验或改进建议…"
            value={body}
            maxLength={1000}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
            }}
          />
          <div className="pg-composer-foot">
            <button className="btn btn-primary" disabled={busy || !body.trim()}>{busy ? '发表中…' : '发表评论'}</button>
          </div>
        </form>
      ) : (
        <p className="pg-note">
          <Link to={`/login?next=${encodeURIComponent(loc.pathname)}`}>登录</Link> 后参与讨论
        </p>
      )}
      {items === null ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /></div>
      ) : items.length === 0 ? (
        <p className="muted">还没有评论，来说第一句吧。</p>
      ) : (
        <ul className="pg-comments">
          {items.map((c) => (
            <li key={c.id} className="pg-comment">
              <Avatar name={c.author.displayName || c.author.handle} url={c.author.avatarUrl} size={32} />
              <div className="pg-comment-body">
                <div className="pg-comment-meta">
                  <Link to={`/u/${c.author.handle}`}>{c.author.displayName}</Link>
                  <time className="pg-hint" dateTime={c.createdAt}>{timeAgo(c.createdAt)}</time>
                </div>
                <p>{c.body}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="pg-more"><button className="btn" onClick={more}>更多评论</button></div>
      )}
    </section>
  );
}

export default function CommunityWork() {
  const { id = '' } = useParams();
  const user = useAuth((s) => s.user);
  const nav = useNavigate();
  const loc = useLocation();
  const [w, setW] = useState<CWork | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'like' | 'fav' | 'remix' | null>(null);
  const [report, setReport] = useState(false);
  const [names, setNames] = useState<{ printers: PrinterInfo[]; materials: MaterialInfo[] } | null>(null);

  useEffect(() => {
    setW(null);
    setMissing(false);
    setError('');
    platform
      .getCommunityWork(id)
      .then(setW)
      .catch((e) => (e instanceof ApiError && e.status === 404 ? setMissing(true) : setError(errMsg(e, '加载失败'))));
  }, [id, user?.id]);

  useEffect(() => {
    workbench.printers().then(setNames).catch(() => undefined);
  }, []);

  if (missing) return <NotFound what="作品" />;

  const needLogin = () => {
    nav(`/login?next=${encodeURIComponent(loc.pathname)}`);
  };

  async function toggleLike() {
    if (!w) return;
    if (!user) return needLogin();
    const on = !w.likedByMe;
    const prev = w;
    setW({ ...w, likedByMe: on, likes: w.likes + (on ? 1 : -1) });
    setBusy('like');
    try {
      const r = await platform.like(w.id, on);
      setW((x) => (x ? { ...x, ...r } : x));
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
    const on = !w.favoritedByMe;
    const prev = w;
    setW({ ...w, favoritedByMe: on, favorites: w.favorites + (on ? 1 : -1) });
    setBusy('fav');
    try {
      const r = await platform.favorite(w.id, on);
      setW((x) => (x ? { ...x, ...r } : x));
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

  const printerName = w?.printer ? names?.printers.find((p) => p.id === w.printer)?.name ?? w.printer : null;
  const materialName = w?.material ? names?.materials.find((m) => m.id === w.material)?.name ?? w.material.toUpperCase() : null;
  const isMine = !!w && !!user && w.ownerId === user.id;

  return (
    <AppShell title={w?.title ?? '作品'}>
      <nav className="pg-hint" aria-label="面包屑" style={{ marginBottom: 12 }}>
        <Link to="/community">社区</Link> / <span>{w?.title ?? '…'}</span>
      </nav>
      {error ? (
        <div className="empty pg-empty"><p className="pg-error">{error}</p></div>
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
                {w.remixOf && (
                  <div className="pg-remixof">
                    Remix 自 <Link to={`/community/${encodeURIComponent(w.remixOf.id)}`}>{w.remixOf.title}</Link> · {w.remixOf.owner.displayName}
                  </div>
                )}
              </div>
              <div className="pg-row">
                <Link to={`/u/${w.owner.handle}`} className="pg-owner">
                  <Avatar name={w.owner.displayName || w.owner.handle} url={w.owner.avatarUrl} size={32} />
                  <span>
                    {w.owner.displayName}
                    <span className="pg-hint" style={{ display: 'block', fontWeight: 400 }}>发布于 {timeAgo(w.publishedAt)}</span>
                  </span>
                </Link>
              </div>
              <div className="pg-actions">
                {isMine ? (
                  <Link to={workHref(w)} className="btn btn-primary">在工作台打开</Link>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={remix} disabled={busy === 'remix'}>
                    <Icon name="remix" /> {busy === 'remix' ? '正在复制…' : 'Remix 到我的作品'}
                  </button>
                )}
                <button type="button" className="btn pg-toggle pg-like" aria-pressed={w.likedByMe} onClick={toggleLike} disabled={busy === 'like'} aria-label={`点赞，${w.likes} 人已赞`}>
                  <Icon name="heart" fill={w.likedByMe} /> {fmtCount(w.likes)}
                </button>
                <button type="button" className="btn pg-toggle" aria-pressed={w.favoritedByMe} onClick={toggleFav} disabled={busy === 'fav'} aria-label={`收藏，${w.favorites} 人已收藏`}>
                  <Icon name="star" fill={w.favoritedByMe} /> {fmtCount(w.favorites)}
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
                <div><dt>打印机</dt><dd>{printerName ?? '不限'}</dd></div>
                <div><dt>材料</dt><dd>{materialName ?? '不限'}</dd></div>
                <div><dt>耗材</dt><dd>{w.stats ? `${w.stats.grams} g` : '—'}</dd></div>
                <div><dt>打印时间</dt><dd>{w.stats ? fmtMinutes(w.stats.printMinutes) : '—'}</dd></div>
                <div><dt>Remix</dt><dd>{fmtCount(w.remixes)}</dd></div>
                <div><dt>版本</dt><dd>{w.versionCount}</dd></div>
              </dl>
              {!isMine && (
                <div>
                  <button type="button" className="pg-linkbtn" onClick={() => (user ? setReport(true) : needLogin())}>
                    <Icon name="flag" size={13} /> 举报
                  </button>
                </div>
              )}
            </aside>
          </div>

          {w.params && w.params.length > 0 && (
            <section className="pg-section" aria-labelledby="pr-title">
              <h2 id="pr-title">可调参数 <span className="pg-hint">Remix 后可在工作台调整</span></h2>
              <div className="card pg-params">
                {w.params.map((p) => (
                  <div key={p.name} className="pg-param">
                    <span>
                      {p.label} <span className="mono muted">{p.name}</span>
                    </span>
                    <span>
                      <strong className="mono">{p.value}{p.unit ? ` ${p.unit}` : ''}</strong>{' '}
                      <span className="pg-param-range">（{p.min}–{p.max}）</span>
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <Comments id={w.id} count={w.comments} onAdded={() => setW((x) => (x ? { ...x, comments: x.comments + 1 } : x))} />
        </>
      )}
      {report && w && <ReportModal id={w.id} onClose={() => setReport(false)} />}
    </AppShell>
  );
}
