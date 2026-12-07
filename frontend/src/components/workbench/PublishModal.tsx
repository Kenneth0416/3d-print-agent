import { useEffect, useState, type FormEvent } from 'react';
import { platform } from '../../api';
import type { Visibility } from '../../api/platformTypes';
import { toast } from '../../store/toast';
import { Icon, useEscape } from './util';

export function PublishModal({ workId, onClose }: { workId: string; onClose(): void }) {
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [visibility, setVisibility] = useState<Exclude<Visibility, 'private'>>('public');
  const [busy, setBusy] = useState(false);
  useEscape(!busy, onClose);

  useEffect(() => {
    let alive = true;
    platform
      .getWork(workId)
      .then((w) => {
        if (!alive) return;
        setDescription((d) => d || w.description || '');
        setTags((t) => t || w.tags.join(', '));
        if (w.visibility === 'unlisted') setVisibility('unlisted');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await platform.publishWork(workId, {
        visibility,
        description: description.trim(),
        tags: tags.split(/[,，\s]+/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 8),
      });
      toast(visibility === 'public' ? '已发布到社区' : '已生成不公开链接');
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onClick={() => !busy && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="wb-publish-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="modal-head">
          <h2 id="wb-publish-title" className="wb-h2">发布到社区</h2>
          <button type="button" className="btn btn-ghost icon-btn" aria-label="关闭" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span>描述</span>
            <textarea className="textarea" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这个零件是做什么的？打印建议？" autoFocus />
          </label>
          <label className="field">
            <span>标签（逗号分隔，最多 8 个）</span>
            <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="支架, 家居, 收纳" />
          </label>
          <fieldset className="wb-fieldset">
            <legend>可见范围</legend>
            <label className="wb-radio">
              <input type="radio" name="vis" checked={visibility === 'public'} onChange={() => setVisibility('public')} />
              <span><b>公开</b><span className="muted"> · 出现在社区，任何人可查看和复刻</span></span>
            </label>
            <label className="wb-radio">
              <input type="radio" name="vis" checked={visibility === 'unlisted'} onChange={() => setVisibility('unlisted')} />
              <span><b>不公开</b><span className="muted"> · 只有拿到链接的人能看到</span></span>
            </label>
          </fieldset>
          <p className="muted wb-small">发布的是当前最新版本的参数化模型。强度相关描述请注明“经验提醒，未经计算”。</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <span className="spinner wb-spin-sm" aria-hidden="true" />}发布
          </button>
        </div>
      </form>
    </div>
  );
}
