import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { platform, type GalleryItem } from '../api';
import { AppShell } from '../components/AppShell';
import { WorkCard } from '../components/WorkCard';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import './pages.css';

/** 收藏 (GET /api/me/favorites) and 点赞 (GET /api/me/likes). */
export default function Favorites() {
  const [sp, setSp] = useSearchParams();
  const tab: 'favorites' | 'likes' = sp.get('tab') === 'likes' ? 'likes' : 'favorites';
  const [items, setItems] = useState<GalleryItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const load = (c?: string) => (tab === 'likes' ? platform.myLikes(c) : platform.myFavorites(c));

  useEffect(() => {
    let live = true;
    setError('');
    setItems(null);
    load()
      .then((p) => {
        if (!live) return;
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => live && setError(errMsg(e, '加载失败')));
    return () => {
      live = false;
    };
  }, [reload, tab]); // eslint-disable-line react-hooks/exhaustive-deps

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await load(cursor);
      setItems((xs) => [...(xs ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <AppShell title={tab === 'likes' ? '点赞' : '收藏'}>
      <div className="pg-head">
        <h1>收藏与点赞</h1>
      </div>
      <div className="pg-toolbar">
        <div className="pg-seg" role="group" aria-label="列表">
          <button type="button" aria-pressed={tab === 'favorites'} onClick={() => setSp({}, { replace: true })}>收藏</button>
          <button type="button" aria-pressed={tab === 'likes'} onClick={() => setSp({ tab: 'likes' }, { replace: true })}>点赞</button>
        </div>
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
          <h2>{tab === 'likes' ? '还没有点赞' : '还没有收藏'}</h2>
          <p style={{ margin: 0 }}>{tab === 'likes' ? '给喜欢的作品点个赞，作者会收到鼓励。' : '在社区看到喜欢的零件，点 ☆ 收藏，之后在这里找到它。'}</p>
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
