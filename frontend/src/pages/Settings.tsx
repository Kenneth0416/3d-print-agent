import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, platform } from '../api';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../store/auth';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import { HANDLE_RE } from './auth/Register';
import './pages.css';

export default function Settings() {
  const user = useAuth((s) => s.user)!;
  const setUser = useAuth((s) => s.setUser);
  const logout = useAuth((s) => s.logout);
  const nav = useNavigate();
  const [f, setF] = useState({ displayName: user.displayName, handle: user.handle, bio: user.bio ?? '' });
  const [errors, setErrors] = useState<{ displayName?: string; handle?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  const dirty = f.displayName !== user.displayName || f.handle !== user.handle || f.bio !== (user.bio ?? '');

  async function save(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    if (!f.displayName.trim()) er.displayName = '显示名称不能为空';
    if (!HANDLE_RE.test(f.handle)) er.handle = '3–20 位小写字母、数字或下划线';
    setErrors(er);
    if (er.displayName || er.handle) return;
    setBusy(true);
    try {
      const patch: Parameters<typeof platform.updateMe>[0] = {};
      if (f.displayName.trim() !== user.displayName) patch.displayName = f.displayName.trim();
      if (f.handle !== user.handle) patch.handle = f.handle;
      if (f.bio !== (user.bio ?? '')) patch.bio = f.bio;
      const u = await platform.updateMe(patch);
      setUser(u);
      setF({ displayName: u.displayName, handle: u.handle, bio: u.bio ?? '' });
      toast('资料已保存');
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code.includes('handle')) setErrors({ handle: e2.message });
      else setErrors({ form: errMsg(e2, '保存失败') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell title="设置" narrow>
      <div className="pg-head">
        <h1>设置</h1>
        <Link to={`/u/${user.handle}`} className="btn btn-ghost">查看个人主页</Link>
      </div>

      <form className="card pg-card" onSubmit={save} noValidate aria-labelledby="st-profile">
        <h2 id="st-profile">个人资料</h2>
        {errors.form && <div className="pg-alert" role="alert">{errors.form}</div>}
        <div className="pg-two">
          <label className="field">
            <span>显示名称</span>
            <input className="input" value={f.displayName} maxLength={40} onChange={(e) => setF({ ...f, displayName: e.target.value })} aria-invalid={!!errors.displayName} autoComplete="nickname" />
            {errors.displayName && <span className="pg-err">{errors.displayName}</span>}
          </label>
          <label className="field">
            <span>用户名</span>
            <input className="input" value={f.handle} maxLength={20} onChange={(e) => setF({ ...f, handle: e.target.value.toLowerCase() })} aria-invalid={!!errors.handle} autoCapitalize="off" spellCheck={false} autoComplete="username" />
            <span className={errors.handle ? 'pg-err' : 'pg-hint'}>{errors.handle ?? `主页地址：/u/${f.handle || '…'}`}</span>
          </label>
        </div>
        <label className="field">
          <span>简介</span>
          <textarea className="textarea" rows={3} maxLength={280} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} placeholder="介绍一下你自己和你常用的打印机" />
          <span className="pg-hint">{f.bio.length} / 280</span>
        </label>
        <div className="pg-card-foot">
          <button type="button" className="btn" disabled={!dirty || busy} onClick={() => setF({ displayName: user.displayName, handle: user.handle, bio: user.bio ?? '' })}>还原</button>
          <button className="btn btn-primary" disabled={!dirty || busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>

      <section className="card pg-card" aria-labelledby="st-account">
        <h2 id="st-account">账号</h2>
        <label className="field">
          <span>邮箱</span>
          <input className="input" value={user.email} readOnly aria-readonly="true" style={{ background: 'var(--surface-2)' }} />
        </label>
        <div className="pg-row">
          <div>
            <strong>密码</strong>
            <div className="pg-hint">我们会向你的邮箱发送重置链接</div>
          </div>
          <Link to={`/forgot?email=${encodeURIComponent(user.email)}`} className="btn">修改密码</Link>
        </div>
        <div className="pg-row">
          <div>
            <strong>退出登录</strong>
            <div className="pg-hint">在这台设备上退出 forma</div>
          </div>
          <button
            type="button"
            className="btn btn-danger"
            onClick={async () => {
              await logout();
              nav('/community', { replace: true });
            }}
          >
            退出登录
          </button>
        </div>
      </section>
    </AppShell>
  );
}
