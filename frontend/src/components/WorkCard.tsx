import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { getAccessToken, request } from '../api/http';
import type { GalleryItem, UserPublic, Visibility, Work } from '../api/platformTypes';
import { Avatar, Icon, useDismiss } from './AppShell';

// ---------- formatting helpers shared by the pages ----------

export function fmtMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? (m ? `${h} 小时 ${m} 分` : `${h} 小时`) : `${m} 分钟`;
}
export function fmtCount(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
export function fmtBytes(n: number): string {
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}
export function timeAgo(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}
export const VISIBILITY_LABEL: Record<Visibility, string> = { private: '私密', unlisted: '仅链接可见', public: '公开' };

function hash(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

// ---------- images behind the bearer token ----------

const blobCache = new Map<string, Promise<string>>();
const isApiUrl = (u: string) => u.startsWith('/api/');

/** Fetches an `/api/files/:id` URL with the access token and returns a (cached) blob URL. */
export function authedObjectUrl(url: string): Promise<string> {
  let p = blobCache.get(url);
  if (!p) {
    p = request<Response>(url, { raw: true }).then(async (r) => URL.createObjectURL(await r.blob()));
    p.catch(() => blobCache.delete(url));
    blobCache.set(url, p);
  }
  return p;
}

/**
 * `src` for a platform file. Public files work as a plain `<img src>`; private ones (my own drafts)
 * need the bearer token, so `priv` fetches them into a blob URL. A plain src that fails is retried
 * once with the token.
 */
export function useFileSrc(url: string | null | undefined, priv = false): { src: string | null; onError: () => void; failed: boolean } {
  const direct = !!url && (!isApiUrl(url) || !priv || !getAccessToken());
  const [state, setState] = useState<{ url: string | null | undefined; src: string | null; failed: boolean; tried: boolean }>({
    url, src: direct ? url! : null, failed: false, tried: false,
  });
  // Reset when the url changes.
  if (state.url !== url) setState({ url, src: direct ? url! : null, failed: false, tried: false });
  const needFetch = !!url && isApiUrl(url) && !state.src && !state.failed;
  useEffect(() => {
    if (!needFetch || !url) return;
    let live = true;
    authedObjectUrl(url)
      .then((s) => live && setState((x) => (x.url === url ? { ...x, src: s, tried: true } : x)))
      .catch(() => live && setState((x) => (x.url === url ? { ...x, failed: true, tried: true } : x)));
    return () => {
      live = false;
    };
  }, [needFetch, url]);
  const onError = useCallback(() => {
    setState((x) => (x.url === url && url && isApiUrl(url) && !x.tried && getAccessToken() ? { ...x, src: null, tried: true } : { ...x, failed: true }));
  }, [url]);
  return { src: state.failed ? null : state.src, onError, failed: state.failed };
}

/** Thumbnail image, or a generated isometric placeholder seeded by the work id. */
export function Thumb({ work, className = '', priv }: { work: { id: string; thumbnailUrl?: string | null }; className?: string; priv?: boolean }) {
  const { src, onError, failed } = useFileSrc(work.thumbnailUrl, priv);
  if (src && !failed) return <img className={`wc-thumb ${className}`} src={src} alt="" loading="lazy" decoding="async" onError={onError} />;
  const h = hash(work.id);
  const hue = h % 360;
  const k = 0.6 + ((h >> 8) % 40) / 100; // box proportions vary per work
  return (
    <div className={`wc-thumb wc-ph ${className}`} style={{ background: `hsl(${hue} 30% 95%)` }} aria-hidden="true">
      <svg viewBox="-60 -60 120 100" preserveAspectRatio="xMidYMid meet">
        <g stroke={`hsl(${hue} 30% 40%)`} strokeWidth="0.8" strokeLinejoin="round">
          <path d={`M0 ${-30 * k} L${40} ${-30 * k + 20} L0 ${-30 * k + 40} L-40 ${-30 * k + 20}Z`} fill={`hsl(${hue} 55% 82%)`} />
          <path d={`M-40 ${-30 * k + 20} L0 ${-30 * k + 40} L0 30 L-40 10Z`} fill={`hsl(${hue} 50% 64%)`} />
          <path d={`M40 ${-30 * k + 20} L0 ${-30 * k + 40} L0 30 L40 10Z`} fill={`hsl(${hue} 45% 54%)`} />
        </g>
      </svg>
    </div>
  );
}

export interface CardAction {
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

function CardMenu({ title, actions }: { title: string; actions: CardAction[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, ref);
  return (
    <div className="wc-menu" ref={ref}>
      <button type="button" className="btn icon-btn wc-menubtn" aria-label={`“${title}”的操作`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="menu wc-menu-pop" role="menu">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              role="menuitem"
              className={a.danger ? 'wc-danger' : ''}
              onClick={() => {
                close();
                a.onSelect();
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Grid card for a work. Gallery items show their author; `actions` adds a ⋯ menu (my works). */
export function WorkCard({
  work,
  href,
  owner,
  showVisibility,
  actions,
  note,
  footer,
}: {
  work: Work | GalleryItem;
  href?: string;
  owner?: UserPublic;
  showVisibility?: boolean;
  actions?: CardAction[];
  /** Replaces the meta line (e.g. “3 天前删除”). */
  note?: string;
  /** Buttons under the card body (recycle bin). */
  footer?: ReactNode;
}) {
  const g = 'author' in work ? work : null;
  const mine = !g;
  const who = owner ?? g?.author;
  const hidden = !g && (work as Work).hidden;
  const body = (
    <>
      <div className="wc-media">
        <Thumb work={work} priv={mine} />
        {(showVisibility || hidden) && (
          <span className="wc-badges">
            {showVisibility && (
              <span className={`chip wc-vis ${work.visibility === 'public' ? 'chip-ok' : work.visibility === 'unlisted' ? 'chip-accent' : ''}`}>
                {work.visibility === 'private' && <Icon name="lock" size={11} />}
                {VISIBILITY_LABEL[work.visibility]}
              </span>
            )}
            {hidden && (
              <span className="chip wc-vis wc-hidden" title={(work as Work).hiddenReason ?? undefined}>
                已被隐藏
              </span>
            )}
          </span>
        )}
      </div>
      <div className="wc-body">
        <h3 className="wc-title">{work.title}</h3>
        {who && (
          <div className="wc-owner">
            <Avatar name={who.displayName || who.handle} url={who.avatarUrl} size={18} />
            <span>{who.displayName}</span>
          </div>
        )}
        <div className="wc-meta">
          {note ? (
            <span className="wc-stat">{note}</span>
          ) : g ? (
            <>
              <span className="wc-stat" title="点赞">
                <Icon name="heart" size={13} fill={g.viewer?.liked} /> {fmtCount(g.stats.likes)}
              </span>
              <span className="wc-stat" title="Remix">
                <Icon name="remix" size={13} /> {fmtCount(g.stats.remixes)}
              </span>
              <span className="wc-stat" title="评论">
                <Icon name="chat" size={13} /> {fmtCount(g.stats.comments)}
              </span>
            </>
          ) : (
            <>
              <span className="wc-stat">{timeAgo(work.updatedAt)}更新</span>
              {work.visibility !== 'private' && (
                <span className="wc-stat wc-print" title="点赞">
                  <Icon name="heart" size={13} /> {fmtCount(work.stats.likes)}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
  return (
    <article className="card wc">
      {href ? (
        <Link to={href} className="wc-link">
          {body}
        </Link>
      ) : (
        <div className="wc-link">{body}</div>
      )}
      {footer && <div className="wc-foot">{footer}</div>}
      {actions && actions.length > 0 && <CardMenu title={work.title} actions={actions} />}
    </article>
  );
}
