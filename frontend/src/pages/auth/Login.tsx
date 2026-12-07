import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { apiMode, OAUTH_ERROR_MESSAGES, platform } from '../../api';
import { AuthFrame } from '../../components/AppShell';
import { useAuth } from '../../store/auth';
import '../pages.css';

/** Only allow same-site relative redirects (browsers treat `/\\host` like `//host`). */
export function safeNext(v: string | null, fallback = '/works') {
  return v && v.startsWith('/') && !v.startsWith('//') && !v.includes('\\') && !/[\u0000-\u001f]/.test(v) ? v : fallback;
}
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function errMsg(e: unknown, fallback = '操作失败，请稍后再试') {
  return e instanceof Error && e.message ? e.message : fallback;
}

const PROVIDERS: Record<string, { name: string; icon: string }> = {
  github: {
    name: 'GitHub',
    icon: 'M12 .5a11.5 11.5 0 0 0-3.6 22.4c.6.1.8-.3.8-.6v-2c-3.2.7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.9 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A11.5 11.5 0 0 0 12 .5z',
  },
  google: {
    name: 'Google',
    icon: 'M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3zM12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22zM6.4 14a6 6 0 0 1 0-3.9V7.4H3.1a10 10 0 0 0 0 9.1L6.4 14zM12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.4L6.4 10C7.2 7.7 9.4 6 12 6z',
  },
};

/** “使用 GitHub 登录” etc. — only the providers the platform has configured. Full-page navigation. */
export function OAuthButtons({ next }: { next: string }) {
  const [providers, setProviders] = useState<string[] | null>(null);
  useEffect(() => {
    platform.oauthProviders().then(setProviders).catch(() => setProviders([]));
  }, []);
  if (!providers?.length) return null;
  return (
    <div className="pg-oauth">
      {providers.map((p) => {
        const meta = PROVIDERS[p] ?? { name: p, icon: '' };
        return (
          <a key={p} className="btn pg-oauth-btn" href={platform.oauthStartUrl(p, next)}>
            {meta.icon && (
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
                <path d={meta.icon} />
              </svg>
            )}
            使用 {meta.name} 继续
          </a>
        );
      })}
      <div className="pg-divider" role="separator"><span>或使用邮箱</span></div>
    </div>
  );
}

export default function Login() {
  const [sp] = useSearchParams();
  const next = safeNext(sp.get('next'));
  const oauthError = sp.get('oauth_error');
  const status = useAuth((s) => s.status);
  const login = useAuth((s) => s.login);
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  if (status === 'authed' && !busy) return <Navigate to={next} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    const id = email.trim();
    if (!id || (id.includes('@') && !EMAIL_RE.test(id))) er.email = '请输入邮箱或用户名';
    if (!password) er.password = '请输入密码';
    setErrors(er);
    if (er.email || er.password) return;
    setBusy(true);
    try {
      await login(id, password);
      nav(next, { replace: true });
    } catch (err) {
      setErrors({ form: errMsg(err, '登录失败') });
      setBusy(false);
    }
  }

  const q = sp.get('next') ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <AuthFrame title="登录 forma" subtitle="继续你的零件设计" footer={<>还没有账号？<Link to={`/register${q}`}>注册</Link></>}>
      {oauthError && (
        <div className="pg-alert" role="alert">
          第三方登录没有成功：{OAUTH_ERROR_MESSAGES[oauthError] ?? '请稍后再试，或改用邮箱登录'}
        </div>
      )}
      {apiMode === 'mock' && (
        <p className="pg-note pg-row" style={{ margin: 0 }}>
          <span>演示模式：可用 demo@forma.dev / forma1234 登录</span>
          <button type="button" className="btn btn-sm" onClick={() => { setEmail('demo@forma.dev'); setPassword('forma1234'); }}>
            填入
          </button>
        </p>
      )}
      <OAuthButtons next={next} />
      <form className="pg-form" onSubmit={submit} noValidate>
        {errors.form && <div className="pg-alert" role="alert">{errors.form}</div>}
        <label className="field">
          <span>邮箱或用户名</span>
          <input className="input" type="text" autoComplete="username" inputMode="email" autoCapitalize="off" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!errors.email} aria-describedby={errors.email ? 'login-email-err' : undefined} autoFocus />
          {errors.email && <span id="login-email-err" className="pg-err">{errors.email}</span>}
        </label>
        <label className="field">
          <span className="pg-row">
            密码
            <Link to={`/forgot${email.includes('@') ? `?email=${encodeURIComponent(email)}` : ''}`}>忘记密码？</Link>
          </span>
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!errors.password} aria-describedby={errors.password ? 'login-pw-err' : undefined} />
          {errors.password && <span id="login-pw-err" className="pg-err">{errors.password}</span>}
        </label>
        <button className="btn btn-primary pg-submit" disabled={busy}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {busy ? '登录中…' : '登录'}
        </button>
      </form>
    </AuthFrame>
  );
}
