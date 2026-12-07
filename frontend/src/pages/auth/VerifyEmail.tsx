// /verify-email?token=… — the link in the verification email (POST /api/auth/verify-email).
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { platform } from '../../api';
import { AuthFrame } from '../../components/AppShell';
import { useAuth } from '../../store/auth';
import { errMsg } from './Login';
import '../pages.css';

export default function VerifyEmail() {
  const [sp] = useSearchParams();
  const token = sp.get('token') ?? '';
  const status = useAuth((s) => s.status);
  const [state, setState] = useState<{ kind: 'busy' } | { kind: 'ok' } | { kind: 'error'; message: string }>(
    token ? { kind: 'busy' } : { kind: 'error', message: '链接缺少 token，请从邮件里重新打开。' },
  );
  const sent = useRef(false);

  useEffect(() => {
    // Tokens are single-use: StrictMode's double effect must not send it twice.
    if (!token || sent.current) return;
    sent.current = true;
    platform
      .verifyEmail(token)
      .then(() => {
        setState({ kind: 'ok' });
        void useAuth.getState().reloadMe();
      })
      .catch((e) => setState({ kind: 'error', message: errMsg(e, '验证失败') }));
  }, [token]);

  // Once auth init finishes, pick up emailVerified for a signed-in user.
  useEffect(() => {
    if (state.kind === 'ok' && status === 'authed') void useAuth.getState().reloadMe();
  }, [state.kind, status]);

  const resend = status === 'authed' && state.kind === 'error';
  return (
    <AuthFrame title="验证邮箱" footer={<Link to={status === 'authed' ? '/works' : '/login'}>{status === 'authed' ? '去我的作品' : '去登录'}</Link>}>
      {state.kind === 'busy' ? (
        <div className="empty" style={{ padding: 16 }}>
          <span className="spinner" aria-hidden="true" /> 正在验证…
        </div>
      ) : state.kind === 'ok' ? (
        <>
          <p className="pg-ok" role="status" style={{ margin: 0 }}>邮箱验证成功，谢谢！</p>
          <Link to={status === 'authed' ? '/works' : '/login'} className="btn btn-primary pg-submit">
            {status === 'authed' ? '继续' : '登录'}
          </Link>
        </>
      ) : (
        <>
          <p className="pg-alert" role="alert" style={{ margin: 0 }}>{state.message}</p>
          {resend ? (
            <button
              type="button"
              className="btn btn-primary pg-submit"
              onClick={async () => {
                try {
                  await platform.resendVerification();
                  setState({ kind: 'error', message: '新的验证邮件已发送，请查收。' });
                } catch (e) {
                  setState({ kind: 'error', message: errMsg(e) });
                }
              }}
            >
              重新发送验证邮件
            </button>
          ) : (
            <p className="pg-hint" style={{ margin: 0 }}>登录后可以在“设置”里重新发送验证邮件。</p>
          )}
        </>
      )}
    </AuthFrame>
  );
}
