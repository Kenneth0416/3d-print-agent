import { Viewer } from '../viewer/Viewer';
import { useWorkbench, type ViewPreset } from '../../store/workbench';
import { fmtBBox, Icon, SEVERITY_LABEL, STATUS_CLASS, statusText } from './util';

const VIEWS: Array<{ id: ViewPreset; label: string }> = [
  { id: 'iso', label: '等轴' },
  { id: 'front', label: '正视' },
  { id: 'top', label: '俯视' },
  { id: 'right', label: '右视' },
];

export function ViewerPane({ compact }: { compact?: boolean }) {
  const project = useWorkbench((s) => s.project);
  const viewRev = useWorkbench((s) => s.viewRev);
  const draftParams = useWorkbench((s) => s.draftParams);
  const showIssues = useWorkbench((s) => s.showIssues);
  const focusIssue = useWorkbench((s) => s.focusIssue);
  const view = useWorkbench((s) => s.view);
  const viewSeq = useWorkbench((s) => s.viewSeq);
  const selection = useWorkbench((s) => s.selection);
  const running = useWorkbench((s) => s.running);
  const printers = useWorkbench((s) => s.printers);
  const setSelection = useWorkbench((s) => s.setSelection);
  const setView = useWorkbench((s) => s.setView);
  const setShowIssues = useWorkbench((s) => s.setShowIssues);
  const setFocusIssue = useWorkbench((s) => s.setFocusIssue);
  const previewRev = useWorkbench((s) => s.previewRev);
  const revert = useWorkbench((s) => s.revert);

  const rev = viewRev ?? project?.head ?? null;
  const isHead = !!rev && rev.rev === project?.head.rev;
  const buildVolume = printers.find((p) => p.id === project?.printer)?.build_volume_mm;
  const empty = !rev || !rev.params.length;
  const issues = rev?.check.issues ?? [];
  // Drop a focused issue that no longer exists on the shown revision.
  const focus = focusIssue ? (issues.find((i) => i.id === focusIssue.id) ?? null) : null;

  return (
    <div className="wb-viewer">
      <Viewer
        revision={rev}
        overrideDims={isHead ? draftParams : undefined}
        issues={issues}
        showIssues={showIssues}
        focusIssue={focus}
        view={view}
        viewSeq={viewSeq}
        selection={selection}
        onSelect={setSelection}
        buildVolume={buildVolume}
        className="wb-canvas"
      />

      {!empty && rev && (
        <div className="wb-ov-tl">
          <span className="wb-ov-tag mono">{fmtBBox(rev.stats.bbox_mm)}</span>
          <span className={`wb-ov-tag wb-c-${STATUS_CLASS[rev.check.status]}`}>
            {rev.check.status === 'pending' && <span className="spinner wb-spin-xs" aria-hidden="true" />}
            {statusText(rev.check)}
          </span>
          {running && (
            <span className="wb-ov-tag">
              <span className="spinner wb-spin-xs" aria-hidden="true" /> AI 正在修改…
            </span>
          )}
        </div>
      )}

      {empty && running && (
        <div className="wb-ov-tl">
          <span className="wb-ov-tag">
            <span className="spinner wb-spin-xs" aria-hidden="true" /> AI 正在生成模型…
          </span>
        </div>
      )}

      {rev && !isHead && project && (
        <div className="wb-ov-preview" role="status">
          <span>
            正在查看 <b>v{rev.rev}</b>
            {rev.candidate ? ` · ${rev.candidate.label}` : ''}
          </span>
          <button className="btn btn-sm" onClick={() => void previewRev(null)}>回到最新</button>
          <button className="btn btn-sm btn-primary" onClick={() => void revert(rev.rev)}>恢复这个版本</button>
        </div>
      )}

      {focus && (
        <div className={`wb-ov-focus wb-sev-${focus.severity}`} role="status">
          <div className="wb-ov-focus-head">
            <b>{focus.title}</b>
            <button className="wb-sel-x" aria-label="关闭问题定位" onClick={() => setFocusIssue(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
          {focus.detail && !compact && <span>{focus.detail}</span>}
          <span className="muted wb-small">{SEVERITY_LABEL[focus.severity]}{focus.part ? ` · ${focus.part}` : ''}</span>
        </div>
      )}

      <div className="wb-viewbar" role="toolbar" aria-label="视角">
        {VIEWS.map((v) => (
          <button key={v.id} aria-pressed={view === v.id} className={view === v.id ? 'is-on' : ''} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
        <span className="wb-viewbar-sep" aria-hidden="true" />
        <button
          aria-pressed={showIssues}
          className={showIssues ? 'is-issue' : ''}
          onClick={() => {
            setShowIssues(!showIssues);
            if (showIssues) setFocusIssue(null);
          }}
        >
          {compact ? '问题' : '显示问题'}
          {issues.length > 0 && <span className="wb-count">{issues.length}</span>}
        </button>
      </div>
    </div>
  );
}
