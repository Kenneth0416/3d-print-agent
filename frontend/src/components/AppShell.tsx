import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { platform } from '../api';
import { canModerate, useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { useDevice } from '../hooks/useMedia';
import './shell.css';

/** Sets document.title as "<title> · forma". */
export function useTitle(title: string | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · forma` : 'forma';
  }, [title]);
}

export function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="sh-logo" aria-label="forma 首页">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path d="M12 2 21 7v10l-9 5-9-5V7z" fill="#0a6dd9" />
        <path d="M12 12 21 7M12 12v10M12 12 3 7" stroke="#fff" strokeWidth="1.4" fill="none" />
      </svg>
      <span>forma</span>
    </Link>
  );
}

export function Avatar({ name, url, size = 28 }: { name: string; url?: string | null; size?: number }) {
  const ch = (name.trim()[0] ?? '?').toUpperCase();
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return url ? (
    <img className="sh-avatar" src={url} alt="" width={size} height={size} style={{ width: size, height: size }} />
  ) : (
    <span className="sh-avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.45, background: `hsl(${h} 55% 88%)`, color: `hsl(${h} 50% 28%)` }}>
      {ch}
    </span>
  );
}

/** Accessible modal: Esc / backdrop closes, focus moves in and is restored on close. */
export function Modal({ title, onClose, children, footer, busy, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; busy?: boolean; wide?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('[autofocus], input, textarea, select, button:not(.sh-modal-x)');
    (first ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className={`modal sh-modal ${wide ? 'sh-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} ref={ref} tabIndex={-1}>
        <div className="modal-head">
          <h2 id={id} className="sh-modal-title">{title}</h2>
          <button type="button" className="btn btn-ghost icon-btn sh-modal-x" onClick={onClose} aria-label="关闭">
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

const ICONS: Record<string, string> = {
  x: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  remix: 'M4 7h11l-3-3M20 17H9l3 3M18 7a3 3 0 0 1 2 3M6 17a3 3 0 0 1-2-3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  chat: 'M4 5h16v11H9l-5 4z',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  weight: 'M6 8h12l2 12H4zM9 8a3 3 0 0 1 6 0',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  shield: 'M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z',
  reply: 'M10 8 5 12l5 4M5 12h9a5 5 0 0 1 5 5v1',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
};
export function Icon({ name, size = 16, fill }: { name: keyof typeof ICONS | string; size?: number; fill?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name] ?? ''} />
    </svg>
  );
}

/** Closes a popover on outside click / Esc. */
export function useDismiss(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close, ref]);
}

function UserMenu() {
  const user = useAuth((s) => s.user)!;
  const logout = useAuth((s) => s.logout);
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(() => setOpen(false)).current;
  useDismiss(open, close, ref);
  return (
    <div className="sh-usermenu" ref={ref}>
      <button type="button" className="btn btn-ghost sh-userbtn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label={`账号菜单：${user.displayName}`}>
        <Avatar name={user.displayName || user.handle} url={user.avatarUrl} />
      </button>
      {open && (
        <div className="menu sh-menu" role="menu">
          <div className="sh-menu-who">
            <strong>{user.displayName}</strong>
            <span className="hint">@{user.handle}</span>
          </div>
          <Link role="menuitem" to={`/u/${user.handle}`} onClick={close}>个人主页</Link>
          <Link role="menuitem" to="/works" onClick={close}>我的作品</Link>
          <Link role="menuitem" to="/favorites" onClick={close}>收藏与点赞</Link>
          <Link role="menuitem" to="/settings" onClick={close}>设置</Link>
          {canModerate(user.role) && (
            <Link role="menuitem" to="/admin/reports" onClick={close}>举报处理</Link>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              close();
              await logout();
              nav('/community');
            }}
          >
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}

function TabBar() {
  const user = useAuth((s) => s.user);
  const loc = useLocation();
  const meHref = user ? `/u/${user.handle}` : `/login?next=${encodeURIComponent(loc.pathname)}`;
  const meActive = user ? loc.pathname === `/u/${user.handle}` || loc.pathname === '/settings' : loc.pathname === '/login';
  const tab = (to: string, label: string, icon: string, active?: boolean) => (
    <NavLink to={to} className={({ isActive }) => `sh-tab ${(active ?? isActive) ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}>
      <Icon name={icon} size={22} />
      <span>{label}</span>
    </NavLink>
  );
  return (
    <nav className="sh-tabbar" aria-label="主导航">
      {tab('/community', '社区', 'globe')}
      {tab('/works', '我的作品', 'grid')}
      <Link to="/new" className="sh-tab sh-tab-new" aria-label="新建">
        <span className="sh-tab-plus"><Icon name="plus" size={22} /></span>
      </Link>
      {tab('/favorites', '收藏', 'star')}
      {tab(meHref, '我的', 'user', meActive)}
    </nav>
  );
}

/** “请验证邮箱” strip for signed-in users whose email isn't verified yet. Dismissal lasts for the tab. */
function VerifyBanner() {
  const user = useAuth((s) => s.user);
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('forma.verifyBanner') === 'off');
  const [busy, setBusy] = useState(false);
  if (!user || user.emailVerified || hidden) return null;
  return (
    <div className="sh-banner" role="status">
      <Icon name="mail" />
      <span className="sh-banner-text">
        请查收 <strong>{user.email}</strong> 的验证邮件，验证后才能找回密码。
      </span>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await platform.resendVerification();
            toast('验证邮件已重新发送');
          } catch (e) {
            toast(e instanceof Error ? e.message : '发送失败', 'error');
          } finally {
            setBusy(false);
          }
        }}
      >
        重新发送
      </button>
      <button
        type="button"
        className="btn btn-ghost icon-btn"
        aria-label="暂时隐藏"
        onClick={() => {
          sessionStorage.setItem('forma.verifyBanner', 'off');
          setHidden(true);
        }}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}

export function AppShell({ children, title, narrow }: { children: ReactNode; title?: string; narrow?: boolean }) {
  useTitle(title);
  const device = useDevice();
  const phone = device === 'phone';
  const status = useAuth((s) => s.status);
  const loc = useLocation();
  const next = encodeURIComponent(loc.pathname + loc.search);
  return (
    <div className={`sh-root ${phone ? 'sh-phone' : ''}`}>
      <a href="#sh-main" className="sh-skip">跳到正文</a>
      <header className="sh-top">
        <div className="sh-top-inner">
          <Logo />
          {!phone && (
            <nav className="sh-nav" aria-label="主导航">
              <NavLink to="/community" className="sh-navlink">社区</NavLink>
              <NavLink to="/works" className="sh-navlink">我的作品</NavLink>
              <NavLink to="/favorites" className="sh-navlink">收藏</NavLink>
            </nav>
          )}
          <div className="sh-spacer" />
          {!phone && (
            <Link to="/new" className="btn btn-primary">
              <Icon name="plus" /> 新建
            </Link>
          )}
          {status === 'authed' ? (
            <UserMenu />
          ) : status === 'anon' ? (
            <div className="sh-auth">
              <Link to={`/login?next=${next}`} className="btn btn-ghost">登录</Link>
              {!phone && <Link to={`/register?next=${next}`} className="btn">注册</Link>}
            </div>
          ) : null}
        </div>
      </header>
      <VerifyBanner />
      <main id="sh-main" className={`sh-main ${narrow ? 'sh-narrow' : ''}`}>{children}</main>
      {phone && <TabBar />}
    </div>
  );
}

/** Layout for login / register / password pages: centred card on desktop, full-width on phones. */
export function AuthFrame({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  useTitle(title);
  return (
    <div className="sh-authpage">
      <header className="sh-auth-top">
        <Logo to="/community" />
      </header>
      <main className="sh-authcard card">
        <h1 className="sh-auth-title">{title}</h1>
        {subtitle && <p className="sh-auth-sub muted">{subtitle}</p>}
        {children}
      </main>
      {footer && <div className="sh-auth-foot">{footer}</div>}
    </div>
  );
}
