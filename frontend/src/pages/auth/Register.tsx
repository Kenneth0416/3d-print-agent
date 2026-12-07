import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api';
import { AuthFrame } from '../../components/AppShell';
import { useAuth } from '../../store/auth';
import { EMAIL_RE, errMsg, safeNext } from './Login';
import '../pages.css';

export const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

type Errs = Partial<Record<'email' | 'handle' | 'password' | 'confirm' | 'form', string>>;

export default function Register() {
  const [sp] = useSearchParams();
  const next = safeNext(sp.get('next'), '/new');
  const status = useAuth((s) => s.status);
  const register = useAuth((s) => s.register);
  const nav = useNavigate();
  const [f, setF] = useState({ email: '', handle: '', password: '', confirm: '' });
  const [errors, setErrors] = useState<Errs>({});
  const [busy, setBusy] = useState(false);

  if (status === 'authed' && !busy) return <Navigate to={next} replace />;

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: k === 'handle' ? e.target.value.toLowerCase() : e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: Errs = {};
    if (!EMAIL_RE.test(f.email.trim())) er.email = '请输入有效的邮箱地址';
    if (!HANDLE_RE.test(f.handle)) er.handle = '3–20 位小写字母、数字或下划线';
    if (f.password.length < 8) er.password = '密码至少 8 位';
    if (f.confirm !== f.password) er.confirm = '两次输入的密码不一致';
    setErrors(er);
    if (Object.keys(er).length) return;
    setBusy(true);
    try {
      await register(f.email.trim(), f.password, f.handle);
      nav(next, { replace: true });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code.includes('email')) setErrors({ email: errMsg(err) });
      else if (code.includes('handle')) setErrors({ handle: errMsg(err) });
      else if (code.includes('password')) setErrors({ password: errMsg(err) });
      else setErrors({ form: errMsg(err, '注册失败') });
      setBusy(false);
    }
  }

  const field = (k: keyof typeof f, label: string, type: string, autoComplete: string, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        type={type}
        autoComplete={autoComplete}
        value={f[k]}
        onChange={set(k)}
        aria-invalid={!!errors[k]}
        aria-describedby={`reg-${k}-msg`}
        autoCapitalize="off"
        spellCheck={false}
        autoFocus={k === 'email'}
      />
      {errors[k] ? (
        <span id={`reg-${k}-msg`} className="pg-err">{errors[k]}</span>
      ) : hint ? (
        <span id={`reg-${k}-msg`} className="pg-hint">{hint}</span>
      ) : null}
    </label>
  );

  const q = sp.get('next') ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <AuthFrame title="创建账号" subtitle="用对话做能打印的零件" footer={<>已有账号？<Link to={`/login${q}`}>登录</Link></>}>
      <form className="pg-form" onSubmit={submit} noValidate>
        {errors.form && <div className="pg-alert" role="alert">{errors.form}</div>}
        {field('email', '邮箱', 'email', 'email')}
        {field('handle', '用户名', 'text', 'username', '个人主页地址：/u/用户名，3–20 位小写字母、数字或下划线')}
        {field('password', '密码', 'password', 'new-password', '至少 8 位')}
        {field('confirm', '确认密码', 'password', 'new-password')}
        <button className="btn btn-primary pg-submit" disabled={busy}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {busy ? '注册中…' : '注册'}
        </button>
      </form>
    </AuthFrame>
  );
}
