import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError, platform, type CommunityWork, type PublicUser } from '../api';
import { AppShell, Avatar } from '../components/AppShell';
import { fmtCount, WorkCard } from '../components/WorkCard';
import { useAuth } from '../store/auth';
import { errMsg } from './auth/Login';
import NotFound from './NotFound';
import './pages.css';

export default function Profile() {
  const { handle = '' } = useParams();
  const me = useAuth((s) => s.user);
  const [data, setData] = useState<{ user: PublicUser & { bio?: string }; works: CommunityWork[] } | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setData(null);
    setMissing(false);
    setError('');
    platform
      .userProfile(handle)
      .then((d) => live && setData(d))
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setMissing(true);
        else setError(errMsg(e, '加载失败'));
      });
    return () => {
      live = false;
    };
  }, [handle]);

  if (missing) return <NotFound what="用户" />;
  const u = data?.user;
  const isMe = !!me && !!u && me.id === u.id;
  const likes = data?.works.reduce((s, w) => s + w.likes, 0) ?? 0;
  const remixes = data?.works.reduce((s, w) => s + w.remixes, 0) ?? 0;

  return (
    <AppShell title={u ? `${u.displayName} (@${u.handle})` : `@${handle}`}>
      {error ? (
        <div className="empty pg-empty"><p className="pg-error">{error}</p></div>
      ) : !data || !u ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /> 加载中…</div>
      ) : (
        <>
          <header className="pg-profile">
            <Avatar name={u.displayName || u.handle} url={u.avatarUrl} size={88} />
            <div className="pg-profile-info">
              <h1>{u.displayName}</h1>
              <div className="muted">@{u.handle}</div>
              {(isMe ? me?.bio : u.bio) && <p>{isMe ? me?.bio : u.bio}</p>}
              <p className="pg-hint">
                {data.works.length} 个公开作品 · 获赞 {fmtCount(likes)} · 被 Remix {fmtCount(remixes)} 次
              </p>
            </div>
            {isMe && (
              <div className="pg-actions">
                <Link to="/settings" className="btn">编辑资料</Link>
                <Link to="/works" className="btn">我的全部作品</Link>
              </div>
            )}
          </header>
          <h2 style={{ fontSize: 16, marginBottom: 12 }}>公开作品</h2>
          {data.works.length === 0 ? (
            <div className="empty pg-empty">
              <p style={{ margin: 0 }}>{isMe ? '你还没有公开作品。在“我的作品”里把作品设为公开，就会显示在这里。' : '还没有公开作品。'}</p>
              {isMe && <Link to="/works" className="btn btn-primary">去发布</Link>}
            </div>
          ) : (
            <div className="pg-grid">
              {data.works.map((w) => (
                <WorkCard key={w.id} work={w} href={`/community/${encodeURIComponent(w.id)}`} owner={u} />
              ))}
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
