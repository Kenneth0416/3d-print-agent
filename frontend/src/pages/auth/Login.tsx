import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { apiMode } from '../../api';
import { AuthFrame } from '../../components/AppShell';
import { useAuth } from '../../store/auth';
import '../pages.css';

/** Only allow same-site relative redirects. */
export function safeNext(v: string | null, fallback = '/works') {
  return v && v.startsWith('/') && !v.startsWith('//') ? v : fallback;
}
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function errMsg(e: unknown, fallback = '操作失败，请稍后再试') {
  return e instanceof Error && e.message ? e.message : fallback;
}

export default function Login() {
  const [sp] = useSearchParams();
  const next = safeNext(sp.get('next'));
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
    if (!EMAIL_RE.test(email.trim())) er.email = '请输入有效的邮箱地址';
    if (!password) er.password = '请输入密码';
    setErrors(er);
    if (er.email || er.password) return;
    setBusy(true);
    try {
      await login(email.trim(), password);
      nav(next, { replace: true });
    } catch (err) {
      setErrors({ form: errMsg(err, '登录失败') });
      setBusy(false);
    }
  }

  const q = sp.get('next') ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <AuthFrame
      title="登录 forma"
      subtitle="继续你的零件设计"
      footer={<>还没有账号？<Link to={`/register${q}`}>注册</Link></>}
    >
      {apiMode === 'mock' && (
        <p className="pg-note pg-row" style={{ margin: 0 }}>
          <span>演示模式：可用 demo@forma.dev / forma1234 登录</span>
          <button type="button" className="btn btn-sm" onClick={() => { setEmail('demo@forma.dev'); setPassword('forma1234'); }}>
            填入
          </button>
        </p>
      )}
      <form className="pg-form" onSubmit={submit} noValidate>
        {errors.form && <div className="pg-alert" role="alert">{errors.form}</div>}
        <label className="field">
          <span>邮箱</span>
          <input className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!errors.email} aria-describedby={errors.email ? 'login-email-err' : undefined} autoFocus />
          {errors.email && <span id="login-email-err" className="pg-err">{errors.email}</span>}
        </label>
        <label className="field">
          <span className="pg-row">
            密码
            <Link to={`/forgot${email ? `?email=${encodeURIComponent(email)}` : ''}`}>忘记密码？</Link>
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
