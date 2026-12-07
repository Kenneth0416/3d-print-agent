import type { KeyboardEvent } from 'react';
import { useWorkbench, type RightTab } from '../../store/workbench';
import { CheckPanel } from './CheckPanel';
import { CodePanel } from './CodePanel';
import { ParamsPanel } from './ParamsPanel';
import { Icon } from './util';

export const RIGHT_TABS: Array<{ id: RightTab; label: string }> = [
  { id: 'params', label: '参数' },
  { id: 'check', label: '打印检查' },
  { id: 'code', label: '代码' },
];

export function useIssueCount() {
  return useWorkbench((s) => (s.viewRev ?? s.project?.head)?.check.issues.filter((i) => i.severity !== 'info').length ?? 0);
}

/** Keyboard support for a horizontal tablist (←/→/Home/End). */
export function tabKeys<T extends string>(ids: T[], cur: T, set: (t: T) => void) {
  return (e: KeyboardEvent) => {
    const i = ids.indexOf(cur);
    let n = -1;
    if (e.key === 'ArrowRight') n = (i + 1) % ids.length;
    else if (e.key === 'ArrowLeft') n = (i - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = ids.length - 1;
    if (n < 0) return;
    e.preventDefault();
    set(ids[n]);
    const btn = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')[n];
    btn?.focus();
  };
}

export function RightPanel({ onClose, onLocate }: { onClose?(): void; onLocate?(): void }) {
  const tab = useWorkbench((s) => s.tab);
  const setTab = useWorkbench((s) => s.setTab);
  const issues = useIssueCount();
  return (
    <div className="wb-right">
      <div className="wb-tabs" role="tablist" aria-label="属性面板" onKeyDown={tabKeys(RIGHT_TABS.map((t) => t.id), tab, setTab)}>
        {RIGHT_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`wb-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="wb-tabpanel"
            tabIndex={tab === t.id ? 0 : -1}
            className={tab === t.id ? 'is-on' : ''}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'check' && issues > 0 && <span className="wb-count">{issues}</span>}
          </button>
        ))}
        {onClose && (
          <>
            <div className="wb-grow" />
            <button className="btn btn-ghost icon-btn" aria-label="关闭面板" onClick={onClose}>
              <Icon name="close" />
            </button>
          </>
        )}
      </div>
      <div className="wb-tabpanel" id="wb-tabpanel" role="tabpanel" aria-labelledby={`wb-tab-${tab}`}>
        <PanelBody tab={tab} onLocate={onLocate} />
      </div>
    </div>
  );
}

export function PanelBody({ tab, onLocate }: { tab: RightTab; onLocate?(): void }) {
  if (tab === 'params') return <ParamsPanel />;
  if (tab === 'check') return <CheckPanel onLocate={onLocate} />;
  return <CodePanel />;
}
