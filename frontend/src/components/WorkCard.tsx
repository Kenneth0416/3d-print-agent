import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CommunityWork, PublicUser, Visibility, Work } from '../api/platformTypes';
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

/** Thumbnail image, or a generated isometric placeholder seeded by the work id. */
export function Thumb({ work, className = '' }: { work: Pick<Work, 'id' | 'title' | 'thumbUrl'>; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (work.thumbUrl && !failed)
    return <img className={`wc-thumb ${className}`} src={work.thumbUrl} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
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

/** Grid card for a work. Pass `owner` for community cards; `actions` adds a ⋯ menu (my works). */
export function WorkCard({
  work,
  href,
  owner,
  showVisibility,
  actions,
}: {
  work: Work | CommunityWork;
  href: string;
  owner?: PublicUser;
  showVisibility?: boolean;
  actions?: CardAction[];
}) {
  const cw = 'likes' in work ? work : null;
  const who = owner ?? cw?.owner;
  return (
    <article className="card wc">
      <Link to={href} className="wc-link">
        <div className="wc-media">
          <Thumb work={work} />
          {showVisibility && (
            <span className={`chip wc-vis ${work.visibility === 'public' ? 'chip-ok' : work.visibility === 'unlisted' ? 'chip-accent' : ''}`}>
              {work.visibility === 'private' && <Icon name="lock" size={11} />}
              {VISIBILITY_LABEL[work.visibility]}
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
            {cw && (
              <>
                <span className="wc-stat" title="点赞">
                  <Icon name="heart" size={13} /> {fmtCount(cw.likes)}
                </span>
                <span className="wc-stat" title="Remix">
                  <Icon name="remix" size={13} /> {fmtCount(cw.remixes)}
                </span>
              </>
            )}
            {work.stats && (
              <span className="wc-stat wc-print">
                {work.stats.grams} g · {fmtMinutes(work.stats.printMinutes)}
              </span>
            )}
            {!cw && !work.stats && <span className="wc-stat">{timeAgo(work.updatedAt)}更新</span>}
          </div>
        </div>
      </Link>
      {actions && actions.length > 0 && <CardMenu title={work.title} actions={actions} />}
    </article>
  );
}
