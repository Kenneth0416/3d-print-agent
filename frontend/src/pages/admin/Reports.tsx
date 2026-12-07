// /admin/reports — moderator queue (GET /api/admin/reports, POST /api/admin/reports/:id/resolve).
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { platform, REPORT_REASONS, type AdminReport, type ModerationAction, type ReportStatus } from '../../api';
import { AppShell, Avatar, Modal } from '../../components/AppShell';
import { Thumb, timeAgo } from '../../components/WorkCard';
import { useAuth } from '../../store/auth';
import { toast } from '../../store/toast';
import { errMsg } from '../auth/Login';
import '../pages.css';

const STATUS: Array<[ReportStatus, string]> = [['open', '待处理'], ['actioned', '已处理'], ['dismissed', '已驳回']];
const TYPE_LABEL = { work: '作品', comment: '评论', user: '用户' } as const;
const reasonLabel = (r: string) => REPORT_REASONS.find((x) => x.id === r)?.label ?? r;

function actionsFor(r: AdminReport): Array<[ModerationAction, string]> {
  const hidden = !!r.target?.hidden;
  const list: Array<[ModerationAction, string]> = [['none', '不做额外操作']];
  if (r.targetType !== 'user') list.push(hidden ? ['unhide', `恢复显示该${TYPE_LABEL[r.targetType]}`] : ['hide', `隐藏该${TYPE_LABEL[r.targetType]}`]);
  list.push(['suspend_user', r.targetType === 'user' ? '封禁该用户' : '封禁作者']);
  return list;
}

function ResolveModal({ report, onClose, onDone }: { report: AdminReport; onClose: () => void; onDone: () => void }) {
  const me = useAuth((s) => s.user)!;
  const [status, setStatus] = useState<'actioned' | 'dismissed'>('actioned');
  const [action, setAction] = useState<ModerationAction>(report.targetType === 'user' ? 'suspend_user' : report.target?.hidden ? 'none' : 'hide');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await platform.resolveReport(report.id, { status, action: status === 'dismissed' ? 'none' : action, note: note.trim() || undefined });
      toast(status === 'dismissed' ? '已驳回举报' : '已处理举报');
      onDone();
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="处理举报"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" form="resolve-form" className={`btn btn-primary ${status === 'actioned' && action === 'suspend_user' ? 'pg-btn-danger' : ''}`} disabled={busy}>
            {busy ? '提交中…' : '确定'}
          </button>
        </>
      }
    >
      <form id="resolve-form" className="pg-form" onSubmit={submit}>
        {err && <div className="pg-alert" role="alert">{err}</div>}
        <fieldset className="pg-fieldset">
          <legend className="sr-only">结论</legend>
          <label className="pg-radio">
            <input type="radio" name="st" checked={status === 'actioned'} onChange={() => setStatus('actioned')} />
            <span><strong>举报成立</strong><span className="pg-hint">按下面的操作处理</span></span>
          </label>
          <label className="pg-radio">
            <input type="radio" name="st" checked={status === 'dismissed'} onChange={() => setStatus('dismissed')} />
            <span><strong>驳回</strong><span className="pg-hint">被自动隐藏的内容会恢复显示</span></span>
          </label>
        </fieldset>
        {status === 'actioned' && (
          <label className="field">
            <span>操作</span>
            <select className="select input" value={action} onChange={(e) => setAction(e.target.value as ModerationAction)}>
              {actionsFor(report).map(([a, l]) => (
                <option key={a} value={a}>{l}</option>
              ))}
            </select>
            {action === 'suspend_user' && (
              <span className="pg-hint">封禁会让对方所有设备退出登录，并从社区隐藏其作品。{me.role !== 'admin' ? '封禁版主或管理员需要管理员权限。' : ''}</span>
            )}
          </label>
        )}
        <label className="field">
          <span>备注（可选，作者可见隐藏原因）</span>
          <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </label>
        <p className="pg-hint" style={{ margin: 0 }}>同一目标的其他待处理举报会一并关闭。</p>
      </form>
    </Modal>
  );
}

function Target({ r }: { r: AdminReport }) {
  const t = r.target;
  if (!t) return <p className="muted" style={{ margin: 0 }}>目标已不存在</p>;
  if (r.targetType === 'work')
    return (
      <Link to={`/community/${encodeURIComponent(t.workId ?? r.targetId)}`} className="pg-report-target">
        <Thumb work={{ id: r.targetId, thumbnailUrl: typeof t.thumbnailUrl === 'string' ? t.thumbnailUrl : null }} className="pg-report-thumb" />
        <span>
          <strong>{t.title ?? '（无标题）'}</strong>
          {t.author && <span className="pg-hint" style={{ display: 'block' }}>作者 @{t.author.handle}</span>}
        </span>
      </Link>
    );
  if (r.targetType === 'comment')
    return (
      <div className="pg-report-target pg-report-quote">
        <span>
          <span className="pg-report-body">“{t.body || '（已删除）'}”</span>
          <span className="pg-hint" style={{ display: 'block' }}>
            {t.author && <>@{t.author.handle} · </>}
            {t.workId && <Link to={`/community/${encodeURIComponent(t.workId)}`}>查看所在作品</Link>}
          </span>
        </span>
      </div>
    );
  return (
    <Link to={`/u/${t.handle ?? ''}`} className="pg-report-target">
      <Avatar name={t.displayName ?? t.handle ?? '?'} size={32} />
      <span>
        <strong>{t.displayName}</strong> <span className="muted">@{t.handle}</span>
      </span>
    </Link>
  );
}

export default function AdminReports() {
  const [sp, setSp] = useSearchParams();
  const s = sp.get('status');
  const status: ReportStatus = s === 'actioned' || s === 'dismissed' ? s : 'open';
  const [items, setItems] = useState<AdminReport[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [resolving, setResolving] = useState<AdminReport | null>(null);

  useEffect(() => {
    let live = true;
    setItems(null);
    setError('');
    platform
      .adminReports({ status })
      .then((p) => {
        if (!live) return;
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => live && setError(errMsg(e, '加载失败')));
    return () => {
      live = false;
    };
  }, [status, reload]);

  async function more() {
    if (!cursor) return;
    const p = await platform.adminReports({ status, cursor }).catch((e) => (toast(errMsg(e), 'error'), null));
    if (!p) return;
    setItems((xs) => [...(xs ?? []), ...p.items]);
    setCursor(p.nextCursor);
  }

  return (
    <AppShell title="举报处理" narrow>
      <div className="pg-head">
        <h1>举报处理</h1>
      </div>
      <div className="pg-toolbar">
        <div className="pg-seg" role="group" aria-label="状态">
          {STATUS.map(([v, l]) => (
            <button key={v} type="button" aria-pressed={status === v} onClick={() => setSp(v === 'open' ? {} : { status: v }, { replace: true })}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <div className="empty pg-empty">
          <p className="pg-error">{error}</p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
        </div>
      ) : items === null ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /> 加载中…</div>
      ) : items.length === 0 ? (
        <div className="empty pg-empty">
          <h2>{status === 'open' ? '没有待处理的举报' : '暂无记录'}</h2>
        </div>
      ) : (
        <ul className="pg-reports">
          {items.map((r) => (
            <li key={r.id} className="card pg-report">
              <div className="pg-report-head">
                <span className="chip">{TYPE_LABEL[r.targetType]}</span>
                <strong>{reasonLabel(r.reason)}</strong>
                {r.target?.hidden && <span className="chip chip-err">已隐藏</span>}
                <time className="pg-hint" dateTime={r.createdAt}>{timeAgo(r.createdAt)}</time>
              </div>
              <Target r={r} />
              {r.details && <p className="pg-report-details">{r.details}</p>}
              <div className="pg-row">
                <span className="pg-hint">
                  举报人 {r.reporter ? <Link to={`/u/${r.reporter.handle}`}>@{r.reporter.handle}</Link> : '—'}
                  {r.status !== 'open' && r.resolvedAt && <> · 处理于 {timeAgo(r.resolvedAt)}</>}
                  {r.note && <> · 备注：{r.note}</>}
                </span>
                {r.status === 'open' && (
                  <button type="button" className="btn btn-primary" onClick={() => setResolving(r)}>处理</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <div className="pg-more"><button className="btn" onClick={more}>加载更多</button></div>
      )}
      {resolving && (
        <ResolveModal
          report={resolving}
          onClose={() => setResolving(null)}
          onDone={() => {
            setResolving(null);
            setReload((n) => n + 1);
          }}
        />
      )}
    </AppShell>
  );
}
