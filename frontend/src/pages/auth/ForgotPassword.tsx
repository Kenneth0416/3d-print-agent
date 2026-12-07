import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiMode, platform } from '../../api';
import { MOCK_RESET_KEY } from '../../api/mock/mockPlatform';
import { AuthFrame } from '../../components/AppShell';
import { EMAIL_RE, errMsg } from './Login';
import '../pages.css';

export default function ForgotPassword() {
  const [sp] = useSearchParams();
  const [email, setEmail] = useState(sp.get('email') ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [mockToken, setMockToken] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!EMAIL_RE.test(email.trim())) return setErr('请输入有效的邮箱地址');
    setErr('');
    setBusy(true);
    try {
      if (apiMode === 'mock') localStorage.removeItem(MOCK_RESET_KEY);
      await platform.forgotPassword(email.trim());
      if (apiMode === 'mock') setMockToken(localStorage.getItem(MOCK_RESET_KEY));
      setSent(true);
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="重置密码" subtitle="我们会向你的邮箱发送一个重置链接" footer={<Link to="/login">返回登录</Link>}>
      {sent ? (
        <div className="pg-form">
          <p className="pg-ok" role="status" style={{ margin: 0 }}>
            如果 {email.trim()} 已注册，重置邮件马上就到。请在 1 小时内点击邮件中的链接。
          </p>
          {mockToken && (
            <p className="pg-note" style={{ margin: 0 }}>
              演示模式不会真的发邮件：<Link to={`/reset-password?token=${encodeURIComponent(mockToken)}`}>打开重置链接</Link>
            </p>
          )}
          <button type="button" className="btn" onClick={() => setSent(false)}>换个邮箱</button>
        </div>
      ) : (
        <form className="pg-form" onSubmit={submit} noValidate>
          <label className="field">
            <span>邮箱</span>
            <input className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!err} aria-describedby={err ? 'fp-err' : undefined} autoFocus />
            {err && <span id="fp-err" className="pg-err">{err}</span>}
          </label>
          <button className="btn btn-primary pg-submit" disabled={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            发送重置链接
          </button>
        </form>
      )}
    </AuthFrame>
  );
}
