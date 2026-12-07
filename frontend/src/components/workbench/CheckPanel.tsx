import { AuthedImg } from '../AuthedImg';
import { useState } from 'react';
import { workbench } from '../../api';
import type { Issue } from '../../api/types';
import { toast } from '../../store/toast';
import { useWorkbench } from '../../store/workbench';
import { Icon, SEVERITY_LABEL, STATUS_CLASS, statusText } from './util';

const isHeuristic = (i: Issue) => i.check.startsWith('heuristic') || /强度|根部|承重/.test(i.title);

export function CheckPanel({ onLocate }: { onLocate?(): void }) {
  const rev = useWorkbench((s) => s.viewRev ?? s.project?.head ?? null);
  const projectId = useWorkbench((s) => s.projectId);
  const printerName = useWorkbench((s) => s.printers.find((p) => p.id === s.project?.printer)?.name ?? '');
  const materialName = useWorkbench((s) => s.materials.find((m) => m.id === s.project?.material)?.name ?? '');
  const focusIssue = useWorkbench((s) => s.focusIssue);
  const setFocusIssue = useWorkbench((s) => s.setFocusIssue);
  const fixIssue = useWorkbench((s) => s.fixIssue);
  const running = useWorkbench((s) => s.running);
  const isHead = useWorkbench((s) => s.viewRev?.rev === s.project?.head.rev);
  const [checking, setChecking] = useState(false);

  if (!rev || !rev.params.length) return <div className="empty wb-small">还没有模型。建模后会自动做可打印性检查。</div>;
  const c = rev.check;
  const order = { error: 0, warning: 1, info: 2 } as const;
  const issues = [...c.issues].sort((a, b) => order[a.severity] - order[b.severity]);

  const recheck = async () => {
    if (!projectId) return;
    setChecking(true);
    try {
      await workbench.check(projectId, rev.rev);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="wb-panel-pad">
      <div className="wb-check-head">
        <div>
          <div className="wb-check-title">可打印性检查</div>
          <div className="muted wb-small">{printerName} · {materialName} · v{rev.rev}</div>
        </div>
        <span className={`wb-check-status wb-c-${STATUS_CLASS[c.status]}`}>
          {c.status === 'pending' && <span className="spinner wb-spin-xs" aria-hidden="true" />}
          {statusText(c)}
        </span>
      </div>
      <button className="btn btn-sm wb-recheck" onClick={() => void recheck()} disabled={checking || c.status === 'pending'}>
        {checking ? <span className="spinner wb-spin-xs" aria-hidden="true" /> : <Icon name="refresh" size={12} />} 重新检查
      </button>

      {c.status === 'pending' ? (
        <div className="empty wb-small">
          <span className="spinner" aria-hidden="true" />
          正在检查…
        </div>
      ) : issues.length === 0 ? (
        <div className="wb-allpass">
          <span className="wb-allpass-mark" aria-hidden="true">✓</span>
          <div>
            <b>全部通过</b>
            <div className="muted wb-small">水密、壁厚、悬垂、成型尺寸都没有问题。</div>
          </div>
        </div>
      ) : (
        <ul className="wb-issues">
          {issues.map((i) => (
            <li key={i.id} className={`wb-issue wb-sev-${i.severity} ${focusIssue?.id === i.id ? 'is-focus' : ''}`}>
              <div className="wb-issue-head">
                <span className="wb-issue-sev">{SEVERITY_LABEL[i.severity]}</span>
                <b className="wb-issue-title">{i.title}</b>
              </div>
              {i.detail && <p className="wb-issue-detail">{i.detail}</p>}
              {isHeuristic(i) && !i.title.includes('未经计算') && <span className="chip chip-warn">经验提醒，未经计算</span>}
              <div className="wb-issue-actions">
                <button
                  className="btn btn-sm"
                  aria-pressed={focusIssue?.id === i.id}
                  onClick={() => {
                    setFocusIssue(focusIssue?.id === i.id ? null : i);
                    onLocate?.();
                  }}
                >
                  <Icon name="target" size={12} /> 在模型上定位
                </button>
                <button className="btn btn-sm btn-primary" disabled={running || !isHead} title={isHead ? undefined : '只能修复最新版本'} onClick={() => void fixIssue(i)}>
                  <Icon name="spark" size={12} /> 让 AI 修复
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {c.heatmap_url && c.status !== 'pending' && (
        <figure className="wb-heatmap">
          <AuthedImg src={c.heatmap_url} alt="可打印性热力图" />
          <figcaption className="muted wb-small">热力图：颜色越红问题越集中（部分问题无法精确定位时请参考此图）</figcaption>
        </figure>
      )}
    </div>
  );
}
