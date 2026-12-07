import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { platform, type CommunityWork } from '../api';
import { AppShell } from '../components/AppShell';
import { WorkCard } from '../components/WorkCard';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import './pages.css';

export default function Favorites() {
  const [items, setItems] = useState<CommunityWork[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setError('');
    setItems(null);
    platform
      .listFavorites()
      .then((p) => {
        if (!live) return;
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => live && setError(errMsg(e, '加载失败')));
    return () => {
      live = false;
    };
  }, [reload]);

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await platform.listFavorites(cursor);
      setItems((xs) => [...(xs ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <AppShell title="收藏">
      <div className="pg-head">
        <h1>收藏</h1>
      </div>
      {error ? (
        <div className="empty pg-empty">
          <p className="pg-error">{error}</p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
        </div>
      ) : items === null ? (
        <div className="pg-grid" aria-busy="true" aria-label="加载中">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="pg-skel" />)}
        </div>
      ) : items.length === 0 ? (
        <div className="empty pg-empty">
          <h2>还没有收藏</h2>
          <p style={{ margin: 0 }}>在社区看到喜欢的零件，点 ☆ 收藏，之后在这里找到它。</p>
          <Link to="/community" className="btn btn-primary">去社区逛逛</Link>
        </div>
      ) : (
        <>
          <div className="pg-grid">
            {items.map((w) => (
              <WorkCard key={w.id} work={w} href={`/community/${encodeURIComponent(w.id)}`} />
            ))}
          </div>
          {cursor && (
            <div className="pg-more">
              <button className="btn" onClick={more} disabled={loadingMore}>{loadingMore ? '加载中…' : '加载更多'}</button>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
