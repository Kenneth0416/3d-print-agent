import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { platform } from '../../api';
import { AuthFrame } from '../../components/AppShell';
import { useAuth } from '../../store/auth';
import { toast } from '../../store/toast';
import { errMsg } from './Login';
import '../pages.css';

export default function ResetPassword() {
  const [sp] = useSearchParams();
  const token = sp.get('token') ?? '';
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ pw?: string; confirm?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    if (pw.length < 8) er.pw = '密码至少 8 位';
    if (confirm !== pw) er.confirm = '两次输入的密码不一致';
    setErrors(er);
    if (er.pw || er.confirm) return;
    setBusy(true);
    try {
      await platform.resetPassword(token, pw);
      // A reset signs out every device, this one included.
      useAuth.getState().clear();
      toast('密码已重置，所有设备都已退出，请用新密码登录');
      nav('/login', { replace: true });
    } catch (err) {
      setErrors({ form: errMsg(err, '重置失败') });
      setBusy(false);
    }
  }

  if (!token)
    return (
      <AuthFrame title="链接无效" footer={<Link to="/login">返回登录</Link>}>
        <p className="pg-alert" style={{ margin: 0 }}>重置链接缺少 token，请重新申请。</p>
        <Link to="/forgot" className="btn btn-primary pg-submit">重新发送重置邮件</Link>
      </AuthFrame>
    );

  return (
    <AuthFrame title="设置新密码" footer={<Link to="/login">返回登录</Link>}>
      <form className="pg-form" onSubmit={submit} noValidate>
        {errors.form && (
          <div className="pg-alert" role="alert">
            {errors.form} <Link to="/forgot">重新申请</Link>
          </div>
        )}
        <label className="field">
          <span>新密码</span>
          <input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={!!errors.pw} aria-describedby="rp-pw-msg" autoFocus />
          <span id="rp-pw-msg" className={errors.pw ? 'pg-err' : 'pg-hint'}>{errors.pw ?? '至少 8 位'}</span>
        </label>
        <label className="field">
          <span>确认新密码</span>
          <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={!!errors.confirm} aria-describedby={errors.confirm ? 'rp-c-err' : undefined} />
          {errors.confirm && <span id="rp-c-err" className="pg-err">{errors.confirm}</span>}
        </label>
        <button className="btn btn-primary pg-submit" disabled={busy}>
          {busy && <span className="spinner" aria-hidden="true" />}
          保存新密码
        </button>
      </form>
    </AuthFrame>
  );
}
