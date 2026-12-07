import { useCallback, useState } from 'react';
import { ModelThumb } from '../viewer/ModelThumb';
import type { RevisionSummary } from '../../api/types';
import { useWorkbench } from '../../store/workbench';
import { fmtBBox, fmtGrams, fmtMinutes, Icon, STATUS_CLASS, STATUS_LABEL, useEscape } from './util';

export function CompareModal() {
  const comparing = useWorkbench((s) => s.comparing);
  const revisions = useWorkbench((s) => s.revisions);
  const headRev = useWorkbench((s) => s.project?.head.rev);
  const setComparing = useWorkbench((s) => s.setComparing);
  const chooseCandidate = useWorkbench((s) => s.chooseCandidate);
  const previewRev = useWorkbench((s) => s.previewRev);
  const revert = useWorkbench((s) => s.revert);
  const running = useWorkbench((s) => s.running);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setComparing(null), [setComparing]);
  useEscape(!!comparing, close);
  if (!comparing) return null;

  const items = comparing.revs.map((rev) => revisions.find((r) => r.rev === rev)).filter((r): r is RevisionSummary => !!r);
  const isCand = !!comparing.group;
  const minG = Math.min(...items.map((r) => r.stats.grams ?? Infinity));
  const minT = Math.min(...items.map((r) => r.stats.print_minutes ?? Infinity));

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    await fn();
    setBusy(false);
    close();
  };

  return (
    <div className="overlay" onClick={close}>
      <div className="modal wb-compare" role="dialog" aria-modal="true" aria-labelledby="wb-compare-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="wb-compare-title" className="wb-h2">{isCand ? '方案对比' : '版本对比'}</h2>
          <button className="btn btn-ghost icon-btn" aria-label="关闭" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">
          <p className="muted wb-small">按客观指标对比：用料、打印时间、检查与验收结果。强度未经计算。</p>
          <div className="wb-compare-grid" style={{ ['--cols' as string]: String(Math.max(items.length, 1)) }}>
            {items.map((r) => (
              <article key={r.rev} className={`wb-compare-col ${r.rev === headRev ? 'is-head' : ''}`}>
                <ModelThumb glbUrl={r.glb_url} thumbUrl={r.thumb_url} width={220} height={140} alt={`v${r.rev} 缩略图`} className="wb-compare-thumb" />
                <h3 className="wb-compare-name">
                  {r.candidate?.label ?? `v${r.rev}`}
                  <span className="muted"> · v{r.rev}</span>
                </h3>
                {!r.candidate && <p className="wb-small wb-compare-note">{r.note}</p>}
                <dl className="wb-compare-dl">
                  <dt>用料</dt>
                  <dd className={`mono ${r.stats.grams === minG && items.length > 1 ? 'wb-best' : ''}`}>{fmtGrams(r.stats.grams)}</dd>
                  <dt>打印时间</dt>
                  <dd className={`mono ${r.stats.print_minutes === minT && items.length > 1 ? 'wb-best' : ''}`}>{fmtMinutes(r.stats.print_minutes)}</dd>
                  <dt>尺寸</dt>
                  <dd className="mono">{fmtBBox(r.stats.bbox_mm)}</dd>
                  <dt>打印检查</dt>
                  <dd className={`wb-c-${STATUS_CLASS[r.check_status]}`}>{STATUS_LABEL[r.check_status]}</dd>
                  <dt>需求验收</dt>
                  <dd className={r.acceptance_pass ? 'wb-c-ok' : 'wb-c-err'}>{r.acceptance_pass ? '✓ 全部达标' : '✗ 有尺寸未达标'}</dd>
                </dl>
                <div className="wb-compare-actions">
                  {isCand ? (
                    <button className="btn btn-primary" disabled={busy || running} onClick={() => void act(() => chooseCandidate(r.rev))}>
                      选这个
                    </button>
                  ) : (
                    <button className="btn btn-primary" disabled={busy || r.rev === headRev} onClick={() => void act(() => revert(r.rev))}>
                      恢复这个版本
                    </button>
                  )}
                  <button className="btn" onClick={() => void act(() => previewRev(r.rev))}>
                    预览
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
