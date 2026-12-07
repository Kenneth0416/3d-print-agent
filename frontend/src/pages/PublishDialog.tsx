// Publish settings for a work: POST /api/works/:id/publish (and /unpublish). Shared by My works and
// the workbench's 发布 button.
import { useEffect, useState, type FormEvent } from 'react';
import { platform, LICENSES, type Version, type VersionMeta, type WorkDetail } from '../api';
import { Modal } from '../components/AppShell';
import { timeAgo } from '../components/WorkCard';
import { toast } from '../store/toast';
import { errMsg } from './auth/Login';
import './pages.css';

export function parseTags(s: string): string[] {
  return [...new Set(s.split(/[,，、\s]+/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean))].slice(0, 8);
}

type Vis = 'public' | 'unlisted';

export function PublishDialog({
  workId,
  onClose,
  onDone,
  onSaveFirst,
}: {
  workId: string;
  onClose: () => void;
  onDone?: (w: WorkDetail) => void;
  /** Workbench only: saves the model on screen as a new version, so it can be published. */
  onSaveFirst?: () => Promise<Version | null>;
}) {
  const [work, setWork] = useState<WorkDetail | null>(null);
  const [versions, setVersions] = useState<VersionMeta[] | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [f, setF] = useState({ title: '', description: '', tags: '', license: 'CC-BY-4.0', allowRemix: true, visibility: 'public' as Vis, versionId: '' });
  const [busy, setBusy] = useState<'publish' | 'unpublish' | 'save' | null>(null);
  const [err, setErr] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    Promise.all([platform.getWork(workId), platform.listVersions(workId)])
      .then(([w, vs]) => {
        if (!live) return;
        setWork(w);
        setVersions(vs);
        setF((s) => ({
          title: s.title || w.title,
          description: s.description || w.description,
          tags: s.tags || w.tags.join('，'),
          license: w.license || 'CC-BY-4.0',
          allowRemix: w.allowRemix,
          visibility: w.visibility === 'unlisted' ? 'unlisted' : 'public',
          // Default to the newest version (what the workbench shows), not the old published one.
          versionId: vs[0]?.id ?? '',
        }));
      })
      .catch((e) => live && setLoadErr(errMsg(e, '加载失败')));
    return () => {
      live = false;
    };
  }, [workId, reload]);

  const published = !!work && work.visibility !== 'private' && !!work.publishedVersionId;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!f.title.trim()) return setErr('标题不能为空');
    if (!f.versionId) return setErr('还没有可以发布的版本');
    setBusy('publish');
    setErr('');
    try {
      const w = await platform.publishWork(workId, {
        visibility: f.visibility,
        versionId: f.versionId,
        title: f.title.trim(),
        description: f.description.trim(),
        tags: parseTags(f.tags),
        license: f.license,
        allowRemix: f.allowRemix,
      });
      toast(f.visibility === 'public' ? (published ? '已更新社区页面' : '已发布到社区') : '已生成仅链接可见的页面');
      onDone?.(w);
      onClose();
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(null);
    }
  }

  async function unpublish() {
    setBusy('unpublish');
    setErr('');
    try {
      const w = await platform.unpublishWork(workId);
      toast('已取消发布，作品恢复为私密');
      onDone?.(w);
      onClose();
    } catch (e2) {
      setErr(errMsg(e2));
      setBusy(null);
    }
  }

  async function saveFirst() {
    if (!onSaveFirst) return;
    setBusy('save');
    const v = await onSaveFirst();
    setBusy(null);
    if (v) setReload((n) => n + 1);
  }

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));
  const disabled = !!busy || !work;

  return (
    <Modal
      title={published ? '发布设置' : '发布到社区'}
      onClose={onClose}
      busy={!!busy}
      footer={
        <>
          {published && (
            <button type="button" className="btn btn-ghost pg-foot-left" onClick={unpublish} disabled={disabled}>
              {busy === 'unpublish' ? '处理中…' : '取消发布'}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={!!busy}>取消</button>
          <button type="submit" form="publish-form" className="btn btn-primary" disabled={disabled || !versions?.length}>
            {busy === 'publish' && <span className="spinner" aria-hidden="true" />}
            {published ? '更新发布' : '发布'}
          </button>
        </>
      }
    >
      {loadErr ? (
        <div className="pg-alert" role="alert">{loadErr}</div>
      ) : !work || !versions ? (
        <div className="empty"><span className="spinner" aria-hidden="true" /> 加载中…</div>
      ) : (
        <form id="publish-form" className="pg-form" onSubmit={submit} noValidate>
          {err && <div className="pg-alert" role="alert">{err}</div>}
          {work.hidden && (
            <div className="pg-alert" role="note">
              该作品已被管理员隐藏{work.hiddenReason ? `：${work.hiddenReason}` : ''}，发布后社区里暂时看不到。
            </div>
          )}
          {versions.length === 0 ? (
            <div className="pg-note pg-row">
              <span>还没有保存过版本。先保存当前模型，再发布。</span>
              {onSaveFirst && (
                <button type="button" className="btn btn-sm" onClick={saveFirst} disabled={!!busy}>
                  {busy === 'save' ? '保存中…' : '保存当前版本'}
                </button>
              )}
            </div>
          ) : (
            <label className="field">
              <span>发布哪个版本</span>
              <select className="select input" value={f.versionId} onChange={(e) => set('versionId', e.target.value)}>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number}
                    {v.message ? ` · ${v.message}` : ''}
                    {v.id === work.publishedVersionId ? '（已发布）' : ''} · {timeAgo(v.createdAt)}
                  </option>
                ))}
              </select>
              <span className="pg-hint">
                社区展示所选版本；之后在工作台继续修改不会影响已发布的内容。
                {onSaveFirst && (
                  <>
                    {' '}
                    <button type="button" className="pg-inline-link" onClick={saveFirst} disabled={!!busy}>
                      {busy === 'save' ? '保存中…' : '把当前模型保存为新版本'}
                    </button>
                  </>
                )}
              </span>
            </label>
          )}
          <label className="field">
            <span>标题</span>
            <input className="input" value={f.title} maxLength={120} onChange={(e) => set('title', e.target.value)} aria-invalid={!f.title.trim()} />
          </label>
          <label className="field">
            <span>介绍</span>
            <textarea className="textarea" rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} placeholder="它解决什么问题？打印时有什么要注意的？强度相关请注明“经验提醒，未经计算”。" maxLength={5000} />
          </label>
          <label className="field">
            <span>标签</span>
            <input className="input" value={f.tags} onChange={(e) => set('tags', e.target.value)} placeholder="支架，收纳盒（用逗号分隔，最多 8 个）" />
          </label>
          <fieldset className="pg-fieldset">
            <legend>可见范围</legend>
            <label className="pg-radio">
              <input type="radio" name="vis" checked={f.visibility === 'public'} onChange={() => set('visibility', 'public')} />
              <span>
                <strong>公开</strong>
                <span className="pg-hint">出现在社区和个人主页，所有人可以查看、点赞和 Remix</span>
              </span>
            </label>
            <label className="pg-radio">
              <input type="radio" name="vis" checked={f.visibility === 'unlisted'} onChange={() => set('visibility', 'unlisted')} />
              <span>
                <strong>仅链接可见</strong>
                <span className="pg-hint">不出现在社区列表，拿到链接的人可以查看和 Remix</span>
              </span>
            </label>
          </fieldset>
          <div className="pg-two">
            <label className="field">
              <span>许可协议</span>
              <select className="select input" value={f.license} onChange={(e) => set('license', e.target.value)}>
                {LICENSES.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
                {!LICENSES.some((l) => l.id === f.license) && <option value={f.license}>{f.license}</option>}
              </select>
            </label>
            <label className="pg-check">
              <input type="checkbox" checked={f.allowRemix} onChange={(e) => set('allowRemix', e.target.checked)} />
              <span>
                允许 Remix
                <span className="pg-hint">其他人可以复制一份到自己的作品里修改</span>
              </span>
            </label>
          </div>
        </form>
      )}
    </Modal>
  );
}
