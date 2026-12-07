import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { platform, type GalleryItem } from '../api';
import type { CommunitySort } from '../api/client';
import { AppShell, Icon } from '../components/AppShell';
import { WorkCard } from '../components/WorkCard';
import { useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { useDebounced } from './MyWorks';
import './pages.css';

const SORTS: Array<[CommunitySort, string]> = [['popular', '热门'], ['new', '最新'], ['top', '最多赞']];

/** Popular tags from GET /api/community/tags, loaded once per page view. */
function useTags() {
  const [tags, setTags] = useState<Array<{ tag: string; count: number }> | null>(null);
  useEffect(() => {
    platform.communityTags().then(setTags).catch(() => setTags([]));
  }, []);
  return tags;
}

export default function Community() {
  const status = useAuth((s) => s.status);
  const [sp, setSp] = useSearchParams();
  const sortParam = sp.get('sort');
  const sort: CommunitySort = sortParam === 'new' || sortParam === 'top' ? sortParam : 'popular';
  const tag = sp.get('tag') ?? '';
  const tags = useTags();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const dq = useDebounced(q.trim());
  const [items, setItems] = useState<GalleryItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const reqId = useRef(0);

  const update = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };

  useEffect(() => {
    if ((sp.get('q') ?? '') !== dq) update('q', dq);
  }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = ++reqId.current;
    setItems(null);
    setError('');
    platform
      .listCommunity({ sort, q: dq || undefined, tag: tag || undefined })
      .then((p) => {
        if (id !== reqId.current) return;
        setItems(p.items);
        setCursor(p.nextCursor);
      })
      .catch((e) => id === reqId.current && setError(errMsg(e, '加载失败')));
  }, [sort, tag, dq, reload]);

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const p = await platform.listCommunity({ sort, q: dq || undefined, tag: tag || undefined, cursor });
      setItems((w) => [...(w ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <AppShell title="社区">
      {status === 'anon' ? (
        <section className="pg-hero" aria-labelledby="hero-title">
          <div>
            <h1 id="hero-title">用对话做能打印的零件</h1>
            <p>描述你需要的支架、收纳盒、替换零件，forma 生成参数化模型、检查可打印性并导出 3MF。也可以从社区 Remix 一个，改几个数就能打。</p>
          </div>
          <div className="pg-hero-actions">
            <Link to="/register?next=%2Fnew" className="btn btn-primary">开始建模</Link>
            <Link to="/login" className="btn">登录</Link>
          </div>
        </section>
      ) : (
        <div className="pg-head">
          <h1>社区</h1>
        </div>
      )}

      <div className="pg-toolbar">
        <div className="pg-search" role="search">
          <Icon name="search" />
          <label className="sr-only" htmlFor="cm-q">搜索社区作品</label>
          <input id="cm-q" className="input" type="search" placeholder="搜索零件、标签、作者…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="pg-seg" role="group" aria-label="排序">
          {SORTS.map(([s, label]) => (
            <button key={s} type="button" aria-pressed={sort === s} onClick={() => update('sort', s === 'popular' ? '' : s)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="pg-chips" role="group" aria-label="按标签筛选">
        <button type="button" className="pg-chipbtn" aria-pressed={!tag} onClick={() => update('tag', '')}>全部</button>
        {tag && !tags?.some((t) => t.tag === tag) && (
          <button type="button" className="pg-chipbtn" aria-pressed onClick={() => update('tag', '')}>#{tag}</button>
        )}
        {tags?.map(({ tag: t, count }) => (
          <button key={t} type="button" className="pg-chipbtn" aria-pressed={tag === t} onClick={() => update('tag', tag === t ? '' : t)}>
            {t} <span className="pg-chipcount">{count}</span>
          </button>
        ))}
      </div>

      {error ? (
        <div className="empty pg-empty">
          <p className="pg-error">{error}</p>
          <button className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
        </div>
      ) : items === null ? (
        <div className="pg-grid" aria-busy="true" aria-label="加载中">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="pg-skel" />)}
        </div>
      ) : items.length === 0 ? (
        <div className="empty pg-empty">
          <h2>没有找到相关作品</h2>
          <p style={{ margin: 0 }}>换个关键词，或者自己做一个分享出来。</p>
          <div className="pg-actions">
            {(dq || tag) && <button className="btn" onClick={() => { setQ(''); setSp({}, { replace: true }); }}>清除筛选</button>}
            <Link to="/new" className="btn btn-primary">新建零件</Link>
          </div>
        </div>
      ) : (
        <>
          <div className="pg-grid pg-masonry">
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
