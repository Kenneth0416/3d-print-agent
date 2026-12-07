import { useCallback, useState, type FormEvent } from 'react';
import { workbench } from '../../api';
import type { FeedbackKind } from '../../api/types';
import { toast } from '../../store/toast';
import { useWorkbench } from '../../store/workbench';
import { Icon, useEscape } from './util';

const KINDS: Array<{ id: FeedbackKind; label: string }> = [
  { id: 'hole_tight', label: '孔太紧' },
  { id: 'hole_loose', label: '孔太松' },
  { id: 'warp', label: '翘边' },
  { id: 'other', label: '其他' },
];

function calibrationMessage(c: unknown): string {
  if (c && typeof c === 'object' && 'message' in c && typeof (c as { message: unknown }).message === 'string') return (c as { message: string }).message;
  return '已记录反馈，谢谢！';
}

export function FeedbackCard() {
  const open = useWorkbench((s) => s.feedbackOpen);
  const rev = useWorkbench((s) => s.exportedRev);
  const projectId = useWorkbench((s) => s.projectId);
  const setOpen = useWorkbench((s) => s.setFeedbackOpen);
  const [kind, setKind] = useState<FeedbackKind | null>(null);
  const [note, setNote] = useState('');
  const [measured, setMeasured] = useState('');
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    setKind(null);
    setNote('');
    setMeasured('');
  }, [setOpen]);
  useEscape(open && !busy, close);
  if (!open || rev === null || !projectId) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!kind) return;
    setBusy(true);
    try {
      const m = parseFloat(measured);
      const r = await workbench.feedback(projectId, { rev, kind, note: note.trim() || undefined, measured_mm: Number.isFinite(m) ? m : undefined });
      toast(calibrationMessage(r.calibration), 'info', 5000);
      close();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const holes = kind === 'hole_tight' || kind === 'hole_loose';
  return (
    <form className="wb-feedback card" role="dialog" aria-labelledby="wb-fb-title" onSubmit={submit}>
      <div className="wb-feedback-head">
        <b id="wb-fb-title">打印得怎么样？</b>
        <span className="muted wb-small">v{rev}</span>
        <div className="wb-grow" />
        <button type="button" className="btn btn-ghost icon-btn" aria-label="稍后再说" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      <p className="muted wb-small">打印完成后告诉我结果，我会据此校准这台打印机的档案。</p>
      <div className="wb-feedback-kinds" role="radiogroup" aria-label="问题类型">
        {KINDS.map((k) => (
          <button type="button" key={k.id} role="radio" aria-checked={kind === k.id} className={`wb-kind ${kind === k.id ? 'is-on' : ''}`} onClick={() => setKind(k.id)}>
            {k.label}
          </button>
        ))}
      </div>
      {kind && (
        <>
          {holes && (
            <label className="field">
              <span>实测孔径（mm，可选）</span>
              <input className="input" type="number" inputMode="decimal" step="0.01" value={measured} onChange={(e) => setMeasured(e.target.value)} placeholder="例如 4.3" />
            </label>
          )}
          <label className="field">
            <span>补充说明（可选）</span>
            <textarea className="textarea" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'warp' ? '哪个角翘起来了？' : '还有什么想说的？'} />
          </label>
        </>
      )}
      <div className="wb-feedback-foot">
        <button type="button" className="btn" onClick={close}>稍后再说</button>
        <button type="submit" className="btn btn-primary" disabled={!kind || busy}>
          {busy && <span className="spinner wb-spin-xs" aria-hidden="true" />}提交反馈
        </button>
      </div>
    </form>
  );
}
