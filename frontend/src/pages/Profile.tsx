import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, platform, type GalleryItem, type UserProfile } from '../api';
import { AppShell, Avatar, Icon } from '../components/AppShell';
import { fmtCount, WorkCard } from '../components/WorkCard';
import { useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { ReportModal } from './CommunityWork';
import NotFound from './NotFound';
import './pages.css';

export default function Profile() {
  const { handle = '' } = useParams();
  const me = useAuth((s) => s.user);
  const [u, setU] = useState<UserProfile | null>(null);
  const [works, setWorks] = useState<GalleryItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(false);

  useEffect(() => {
    let live = true;
    setU(null);
    setWorks(null);
    setMissing(false);
    setError('');
    Promise.all([platform.user(handle), platform.userWorks(handle)])
      .then(([p, w]) => {
        if (!live) return;
        setU(p);
        setWorks(w.items);
        setCursor(w.nextCursor);
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setMissing(true);
        else setError(errMsg(e, '加载失败'));
      });
    return () => {
      live = false;
    };
  }, [handle]);

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await platform.userWorks(handle, cursor);
      setWorks((xs) => [...(xs ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  if (missing) return <NotFound what="用户" />;
  const isMe = !!me && !!u && me.id === u.id;
  // My own profile reflects edits from Settings immediately.
  const shown = isMe && me ? { ...u!, displayName: me.displayName, bio: me.bio, avatarUrl: me.avatarUrl, handle: me.handle } : u;

  return (
    <AppShell title={shown ? `${shown.displayName} (@${shown.handle})` : `@${handle}`}>
      {error ? (
        <div className="empty pg-empty"><p className="pg-error">{error}</p></div>
      ) : !shown || !works ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /> 加载中…</div>
      ) : (
        <>
          <header className="pg-profile">
            <Avatar name={shown.displayName || shown.handle} url={shown.avatarUrl} size={88} />
            <div className="pg-profile-info">
              <h1>{shown.displayName}</h1>
              <div className="muted">@{shown.handle}</div>
              {shown.bio && <p>{shown.bio}</p>}
              <p className="pg-hint">
                {shown.stats.publishedWorks} 个公开作品 · 获赞 {fmtCount(shown.stats.likesReceived)} · {new Date(shown.joinedAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' })}加入
              </p>
            </div>
            {isMe ? (
              <div className="pg-actions">
                <Link to="/settings" className="btn">编辑资料</Link>
                <Link to="/works" className="btn">我的全部作品</Link>
              </div>
            ) : (
              me && (
                <button type="button" className="pg-linkbtn pg-linkbtn-danger" onClick={() => setReport(true)}>
                  <Icon name="flag" size={13} /> 举报用户
                </button>
              )
            )}
          </header>
          <h2 className="pg-subhead">公开作品</h2>
          {works.length === 0 ? (
            <div className="empty pg-empty">
              <p style={{ margin: 0 }}>{isMe ? '你还没有公开作品。在“我的作品”里发布一个，就会显示在这里。' : '还没有公开作品。'}</p>
              {isMe && <Link to="/works" className="btn btn-primary">去发布</Link>}
            </div>
          ) : (
            <>
              <div className="pg-grid">
                {works.map((w) => (
                  <WorkCard key={w.id} work={w} href={`/community/${encodeURIComponent(w.id)}`} owner={shown} />
                ))}
              </div>
              {cursor && (
                <div className="pg-more">
                  <button className="btn" onClick={more} disabled={loadingMore}>{loadingMore ? '加载中…' : '加载更多'}</button>
                </div>
              )}
            </>
          )}
        </>
      )}
      {report && u && <ReportModal targetType="user" targetId={u.id} onClose={() => setReport(false)} />}
    </AppShell>
  );
}
