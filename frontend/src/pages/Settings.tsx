import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, platform, type Session } from '../api';
import { AppShell, Avatar, Modal } from '../components/AppShell';
import { timeAgo } from '../components/WorkCard';
import { useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { EMAIL_RE, errMsg } from './auth/Login';
import { fieldErrors, HANDLE_HINT, HANDLE_RE } from './auth/Register';
import './pages.css';

function Profile() {
  const user = useAuth((s) => s.user)!;
  const setUser = useAuth((s) => s.setUser);
  const init = { displayName: user.displayName, handle: user.handle, bio: user.bio ?? '' };
  const [f, setF] = useState(init);
  const [errors, setErrors] = useState<{ displayName?: string; handle?: string; bio?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const dirty = f.displayName !== init.displayName || f.handle !== init.handle || f.bio !== init.bio;

  async function save(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    if (!f.displayName.trim()) er.displayName = '显示名称不能为空';
    if (!HANDLE_RE.test(f.handle)) er.handle = HANDLE_HINT;
    setErrors(er);
    if (er.displayName || er.handle) return;
    setBusy(true);
    try {
      const patch: { displayName?: string; handle?: string; bio?: string } = {};
      if (f.displayName.trim() !== user.displayName) patch.displayName = f.displayName.trim();
      if (f.handle !== user.handle) patch.handle = f.handle;
      if (f.bio !== (user.bio ?? '')) patch.bio = f.bio;
      const u = await platform.updateMe(patch);
      setUser(u);
      setF({ displayName: u.displayName, handle: u.handle, bio: u.bio ?? '' });
      toast('资料已保存');
    } catch (e2) {
      setErrors(fieldErrors(e2, ['displayName', 'handle', 'bio']) ?? { form: errMsg(e2, '保存失败') });
    } finally {
      setBusy(false);
    }
  }

  async function onAvatar(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return toast('头像只支持 PNG、JPEG 或 WebP', 'error');
    if (file.size > 5 * 1024 * 1024) return toast('图片不能超过 5 MB', 'error');
    setAvatarBusy(true);
    try {
      setUser(await platform.uploadAvatar(file));
      toast('头像已更新');
    } catch (e) {
      toast(errMsg(e, '上传失败'), 'error');
    } finally {
      setAvatarBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function removeAvatar() {
    setAvatarBusy(true);
    try {
      setUser(await platform.deleteAvatar());
      toast('已移除头像');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setAvatarBusy(false);
    }
  }

  return (
    <form className="card pg-card" onSubmit={save} noValidate aria-labelledby="st-profile">
      <h2 id="st-profile">个人资料</h2>
      {errors.form && <div className="pg-alert" role="alert">{errors.form}</div>}
      <div className="pg-avatar-row">
        <Avatar name={user.displayName || user.handle} url={user.avatarUrl} size={64} />
        <div className="pg-avatar-actions">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => onAvatar(e.target.files?.[0])} />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={avatarBusy}>
            {avatarBusy ? '上传中…' : user.avatarUrl ? '更换头像' : '上传头像'}
          </button>
          {user.avatarUrl && (
            <button type="button" className="btn btn-ghost" onClick={removeAvatar} disabled={avatarBusy}>移除</button>
          )}
          <span className="pg-hint">PNG / JPEG / WebP</span>
        </div>
      </div>
      <div className="pg-two">
        <label className="field">
          <span>显示名称</span>
          <input className="input" value={f.displayName} maxLength={50} onChange={(e) => setF({ ...f, displayName: e.target.value })} aria-invalid={!!errors.displayName} autoComplete="nickname" />
          {errors.displayName && <span className="pg-err">{errors.displayName}</span>}
        </label>
        <label className="field">
          <span>用户名</span>
          <input className="input" value={f.handle} maxLength={30} onChange={(e) => setF({ ...f, handle: e.target.value.toLowerCase() })} aria-invalid={!!errors.handle} autoCapitalize="off" spellCheck={false} autoComplete="username" />
          <span className={errors.handle ? 'pg-err' : 'pg-hint'}>{errors.handle ?? `主页地址：/u/${f.handle || '…'}`}</span>
        </label>
      </div>
      <label className="field">
        <span>简介</span>
        <textarea className="textarea" rows={3} maxLength={500} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} placeholder="介绍一下你自己和你常用的打印机" />
        <span className={errors.bio ? 'pg-err' : 'pg-hint'}>{errors.bio ?? `${f.bio.length} / 500`}</span>
      </label>
      <div className="pg-card-foot">
        <button type="button" className="btn" disabled={!dirty || busy} onClick={() => setF(init)}>还原</button>
        <button className="btn btn-primary" disabled={!dirty || busy}>{busy ? '保存中…' : '保存'}</button>
      </div>
    </form>
  );
}

function EmailForm({ onDone }: { onDone: () => void }) {
  const user = useAuth((s) => s.user)!;
  const setUser = useAuth((s) => s.setUser);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!EMAIL_RE.test(email.trim())) return setErr('请输入有效的邮箱地址');
    if (user.hasPassword && !password) return setErr('请输入当前密码');
    setBusy(true);
    setErr('');
    try {
      setUser(await platform.changeEmail({ email: email.trim(), password }));
      toast('邮箱已修改，请查收新邮箱里的验证邮件');
      onDone();
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <form className="pg-subform" onSubmit={submit} noValidate>
      {err && <div className="pg-alert" role="alert">{err}</div>}
      <div className="pg-two">
        <label className="field">
          <span>新邮箱</span>
          <input className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        {user.hasPassword && (
          <label className="field">
            <span>当前密码</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
      </div>
      <p className="pg-hint" style={{ margin: 0 }}>修改后需要重新验证；之前发出的验证和重置链接都会失效。</p>
      <div className="pg-card-foot">
        <button type="button" className="btn" onClick={onDone} disabled={busy}>取消</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? '保存中…' : '修改邮箱'}</button>
      </div>
    </form>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const user = useAuth((s) => s.user)!;
  const setUser = useAuth((s) => s.setUser);
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (user.hasPassword && !f.current) return setErr('请输入当前密码');
    if (f.next.length < 8) return setErr('新密码至少 8 位');
    if (f.next !== f.confirm) return setErr('两次输入的密码不一致');
    setBusy(true);
    setErr('');
    try {
      await platform.changePassword({ currentPassword: user.hasPassword ? f.current : undefined, newPassword: f.next });
      setUser({ ...user, hasPassword: true });
      toast('密码已更新，其他设备已退出登录');
      onDone();
    } catch (e2) {
      setErr(e2 instanceof ApiError && e2.code === 'invalid_credentials' ? '当前密码不正确' : errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <form className="pg-subform" onSubmit={submit} noValidate>
      {err && <div className="pg-alert" role="alert">{err}</div>}
      {/* Hidden username helps password managers pair the new password with the account. */}
      <input type="text" autoComplete="username" value={user.email} readOnly hidden />
      {user.hasPassword && (
        <label className="field">
          <span>当前密码</span>
          <input className="input" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoFocus />
          <Link to={`/forgot?email=${encodeURIComponent(user.email)}`} className="pg-hint">忘记当前密码？</Link>
        </label>
      )}
      <div className="pg-two">
        <label className="field">
          <span>新密码</span>
          <input className="input" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} autoFocus={!user.hasPassword} />
          <span className="pg-hint">至少 8 位</span>
        </label>
        <label className="field">
          <span>确认新密码</span>
          <input className="input" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </label>
      </div>
      <div className="pg-card-foot">
        <button type="button" className="btn" onClick={onDone} disabled={busy}>取消</button>
        <button className="btn btn-primary" disabled={busy}>{busy ? '保存中…' : user.hasPassword ? '修改密码' : '设置密码'}</button>
      </div>
    </form>
  );
}

function Account() {
  const user = useAuth((s) => s.user)!;
  const [open, setOpen] = useState<'email' | 'password' | null>(null);
  const [sending, setSending] = useState(false);
  return (
    <section className="card pg-card" aria-labelledby="st-account">
      <h2 id="st-account">账号与安全</h2>
      <div className="pg-row pg-setting">
        <div className="pg-setting-main">
          <strong>邮箱</strong>
          <div className="pg-setting-value">
            <span>{user.email}</span>
            {user.emailVerified ? <span className="chip chip-ok">已验证</span> : <span className="chip chip-warn">未验证</span>}
          </div>
        </div>
        <div className="pg-actions">
          {!user.emailVerified && (
            <button
              type="button"
              className="btn"
              disabled={sending}
              onClick={async () => {
                setSending(true);
                try {
                  await platform.resendVerification();
                  toast('验证邮件已发送');
                } catch (e) {
                  toast(errMsg(e), 'error');
                } finally {
                  setSending(false);
                }
              }}
            >
              重新发送验证
            </button>
          )}
          {open !== 'email' && <button type="button" className="btn" onClick={() => setOpen('email')}>修改邮箱</button>}
        </div>
      </div>
      {open === 'email' && <EmailForm onDone={() => setOpen(null)} />}
      <div className="pg-row pg-setting">
        <div className="pg-setting-main">
          <strong>密码</strong>
          <div className="pg-hint">{user.hasPassword ? '修改后其他设备会退出登录' : '你目前通过第三方账号登录，可以再设置一个密码'}</div>
        </div>
        {open !== 'password' && (
          <button type="button" className="btn" onClick={() => setOpen('password')}>{user.hasPassword ? '修改密码' : '设置密码'}</button>
        )}
      </div>
      {open === 'password' && <PasswordForm onDone={() => setOpen(null)} />}
    </section>
  );
}

function describeUA(ua: string | null): string {
  if (!ua) return '未知设备';
  const os = /iPhone|iPad/.test(ua) ? (/iPad/.test(ua) ? 'iPad' : 'iPhone') : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' · ') || ua.slice(0, 40);
}

function Sessions() {
  const clear = useAuth((s) => s.clear);
  const nav = useNavigate();
  const [items, setItems] = useState<Session[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    platform.sessions().then(setItems).catch((e) => setErr(errMsg(e, '加载失败')));
  }, []);

  async function revoke(s: Session) {
    if (s.current && !confirm('这会让当前设备退出登录，继续？')) return;
    setBusy(s.id);
    try {
      await platform.revokeSession(s.id);
      if (s.current) {
        clear();
        nav('/login', { replace: true });
        return;
      }
      setItems((xs) => xs?.filter((x) => x.id !== s.id) ?? null);
      toast('已让该设备退出登录');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card pg-card" aria-labelledby="st-sessions">
      <h2 id="st-sessions">登录设备</h2>
      {err ? (
        <p className="pg-error" style={{ margin: 0 }}>{err}</p>
      ) : items === null ? (
        <div className="empty" style={{ padding: 12 }}><span className="spinner" aria-hidden="true" /></div>
      ) : (
        <ul className="pg-sessions">
          {items.map((s) => (
            <li key={s.id} className="pg-row pg-setting">
              <div className="pg-setting-main">
                <strong>
                  {describeUA(s.userAgent)} {s.current && <span className="chip chip-accent">当前设备</span>}
                </strong>
                <div className="pg-hint">
                  {s.ip ? `${s.ip} · ` : ''}最近使用 {timeAgo(s.lastUsedAt)} · 首次登录 {new Date(s.createdAt).toLocaleDateString('zh-CN')}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => revoke(s)} disabled={busy === s.id}>
                {busy === s.id ? '处理中…' : '退出登录'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeleteAccountModal({ onClose }: { onClose: () => void }) {
  const user = useAuth((s) => s.user)!;
  const clear = useAuth((s) => s.clear);
  const nav = useNavigate();
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = handle.trim().toLowerCase() === user.handle && (!user.hasPassword || !!password);
  async function go(e?: FormEvent) {
    e?.preventDefault();
    if (!ok) return;
    setBusy(true);
    try {
      await platform.deleteAccount({ confirmHandle: handle.trim(), password: user.hasPassword ? password : undefined });
      clear();
      toast('账号已删除');
      nav('/community', { replace: true });
    } catch (e2) {
      setErr(e2 instanceof ApiError && e2.code === 'invalid_credentials' ? '密码不正确' : errMsg(e2));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="永久删除账号？"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" form="del-account" className="btn btn-primary pg-btn-danger" disabled={!ok || busy}>
            {busy ? '删除中…' : '永久删除'}
          </button>
        </>
      }
    >
      <form id="del-account" className="pg-form" onSubmit={go} noValidate>
        {err && <div className="pg-alert" role="alert">{err}</div>}
        <p style={{ margin: 0 }}>你的账号、全部作品、版本和文件都会被永久删除，无法恢复。</p>
        <label className="field">
          <span>
            输入用户名 <strong className="mono">{user.handle}</strong> 确认
          </span>
          <input className="input" value={handle} onChange={(e) => setHandle(e.target.value)} autoCapitalize="off" spellCheck={false} autoComplete="off" />
        </label>
        {user.hasPassword && (
          <label className="field">
            <span>密码</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
      </form>
    </Modal>
  );
}

export default function Settings() {
  const user = useAuth((s) => s.user)!;
  const logout = useAuth((s) => s.logout);
  const nav = useNavigate();
  const [deleting, setDeleting] = useState(false);

  return (
    <AppShell title="设置" narrow>
      <div className="pg-head">
        <h1>设置</h1>
        <Link to={`/u/${user.handle}`} className="btn btn-ghost">查看个人主页</Link>
      </div>

      <Profile />
      <Account />
      <Sessions />

      <section className="card pg-card" aria-labelledby="st-danger">
        <h2 id="st-danger">其他</h2>
        <div className="pg-row pg-setting">
          <div className="pg-setting-main">
            <strong>退出登录</strong>
            <div className="pg-hint">在这台设备上退出 forma</div>
          </div>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await logout();
              nav('/community', { replace: true });
            }}
          >
            退出登录
          </button>
        </div>
        <div className="pg-row pg-setting">
          <div className="pg-setting-main">
            <strong>删除账号</strong>
            <div className="pg-hint">永久删除账号及其全部作品</div>
          </div>
          <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)}>删除账号</button>
        </div>
      </section>
      {deleting && <DeleteAccountModal onClose={() => setDeleting(false)} />}
    </AppShell>
  );
}
