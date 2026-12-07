import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { platform } from '../../api';
import type { DeviceClass } from '../../hooks/useMedia';
import { useWorkbench } from '../../store/workbench';
import { canUndo, EXPORT_FORMATS, useWorkbenchActions } from './actions';
import { fmtGrams, fmtMinutes, Icon, STATUS_CLASS, statusText, useDismiss, useEscape } from './util';

interface Props {
  workId: string;
  device: DeviceClass;
  onPublish(): void;
  onOpenPanel?(): void;
}

export function TopBar({ workId, device, onPublish, onOpenPanel }: Props) {
  const project = useWorkbench((s) => s.project);
  const viewRev = useWorkbench((s) => s.viewRev);
  const connection = useWorkbench((s) => s.connection);
  const actions = useWorkbenchActions(workId);
  const [sheet, setSheet] = useState(false);
  const phone = device === 'phone';
  const shown = viewRev ?? project?.head ?? null;

  return (
    <header className="wb-top">
      <Link to="/works" className="wb-logo" aria-label="返回我的作品">
        {phone ? <Icon name="back" size={18} /> : <span className="wb-logo-mark"><Icon name="logo" size={16} /></span>}
      </Link>
      {!phone && (
        <Link to="/works" className="wb-crumb">
          我的作品 /
        </Link>
      )}
      <TitleEditor workId={workId} />
      {!phone && shown && <span className="chip wb-rev-chip">v{shown.rev}{shown.rev !== project?.head.rev ? ' · 预览' : ''}</span>}
      {connection === 'reconnecting' && (
        <span className="chip chip-warn wb-conn" role="status">
          <span className="spinner wb-spin-sm" aria-hidden="true" /> {phone ? '' : '重新连接中…'}
        </span>
      )}
      <div className="wb-grow" />
      {!phone && <PrinterSelect />}
      <CostPill compact={phone} />
      {phone ? (
        <button className="btn btn-ghost icon-btn" aria-label="更多操作" aria-haspopup="dialog" onClick={() => setSheet(true)}>
          <Icon name="more" size={18} />
        </button>
      ) : (
        <>
          {device === 'tablet' && onOpenPanel && (
            <button className="btn wb-panel-btn" onClick={onOpenPanel} aria-label="打开参数、检查与代码面板">
              <Icon name="panel" /> 面板
            </button>
          )}
          <button className="btn icon-btn" onClick={actions.undo} disabled={!canUndo(project?.head.parent)} aria-label="撤销到上一版" title="撤销到上一版">
            <Icon name="undo" />
          </button>
          <button className="btn" onClick={() => void actions.save()} disabled={!project || actions.busy === 'save'}>
            <Icon name="save" /> {device === 'desktop' ? '保存版本' : '保存'}
          </button>
          <button className="btn" onClick={onPublish} disabled={!project}>
            <Icon name="share" /> {device === 'desktop' ? '发布到社区' : '发布'}
          </button>
          <ExportMenu onPick={(f) => void actions.exportAs(f)} busy={actions.busy === 'export'} />
        </>
      )}
      {sheet && <OverflowSheet workId={workId} onClose={() => setSheet(false)} onPublish={onPublish} />}
    </header>
  );
}

function TitleEditor({ workId }: { workId: string }) {
  const title = useWorkbench((s) => s.project?.title ?? '');
  const setTitle = useWorkbench((s) => s.setTitle);
  const [draft, setDraft] = useState<string | null>(null);
  const val = draft ?? title;
  const setVal = (v: string | null) => setDraft(v);
  const commit = () => {
    const t = val.trim();
    setDraft(null);
    if (!t) return;
    if (t !== title) {
      void setTitle(t);
      platform.updateWork(workId, { title: t }).catch(() => undefined);
    }
  };
  return (
    <input
      className="wb-title"
      value={val}
      aria-label="项目名称"
      placeholder="未命名零件"
      onChange={(e) => setVal(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setVal(null);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
      size={Math.max(6, Math.min(24, val.length + 2))}
    />
  );
}

export function PrinterSelect({ stacked }: { stacked?: boolean }) {
  const printers = useWorkbench((s) => s.printers);
  const materials = useWorkbench((s) => s.materials);
  const printer = useWorkbench((s) => s.project?.printer ?? '');
  const material = useWorkbench((s) => s.project?.material ?? '');
  const setPrinter = useWorkbench((s) => s.setPrinter);
  return (
    <div className={stacked ? 'wb-printer wb-printer-stacked' : 'wb-printer'}>
      <label className={stacked ? 'field' : 'wb-inline-field'}>
        <span>打印机</span>
        <select className="select" value={printer} onChange={(e) => void setPrinter(e.target.value, material)}>
          {printers.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </label>
      <label className={stacked ? 'field' : 'wb-inline-field'}>
        <span className={stacked ? '' : 'sr-only'}>材料</span>
        <select className="select" value={material} onChange={(e) => void setPrinter(printer, e.target.value)}>
          {materials.map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
      </label>
    </div>
  );
}

function CostPill({ compact }: { compact?: boolean }) {
  const rev = useWorkbench((s) => s.viewRev ?? s.project?.head ?? null);
  const material = useWorkbench((s) => s.materials.find((m) => m.id === s.project?.material)?.name ?? '');
  if (!rev) return null;
  const st = rev.check.status;
  const cls = STATUS_CLASS[st];
  const empty = !rev.params.length;
  return (
    <div className={`wb-cost ${compact ? 'wb-cost-compact' : ''}`} aria-label="打印代价">
      {empty ? (
        <span className="muted">还没有模型</span>
      ) : (
        <>
          <span className="wb-cost-item"><Icon name="clock" size={13} />{fmtMinutes(rev.stats.print_minutes)}</span>
          <span className="wb-cost-item"><Icon name="weight" size={13} />{fmtGrams(rev.stats.grams)}{!compact && material ? ` ${material}` : ''}</span>
          <span className={`wb-status wb-c-${cls}`}>
            {st === 'pending' && <span className="spinner wb-spin-sm" aria-hidden="true" />}
            {compact ? <span className={`badge-dot wb-bg-${cls}`} aria-label={statusText(rev.check)} /> : statusText(rev.check)}
          </span>
        </>
      )}
    </div>
  );
}

function ExportMenu({ onPick, busy }: { onPick(f: (typeof EXPORT_FORMATS)[number]['id']): void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  return (
    <div className="wb-rel" ref={ref}>
      <button className="btn btn-primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} disabled={busy}>
        {busy ? <span className="spinner wb-spin-sm" aria-hidden="true" /> : null}导出 <Icon name="down" size={12} />
      </button>
      {open && (
        <div className="menu wb-menu-right" role="menu">
          {EXPORT_FORMATS.map((f) => (
            <button
              key={f.id}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onPick(f.id);
              }}
            >
              <span>{f.name}</span>
              <span className="hint">{f.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function OverflowSheet({ workId, onClose, onPublish }: { workId: string; onClose(): void; onPublish(): void }) {
  const parent = useWorkbench((s) => s.project?.head.parent);
  const actions = useWorkbenchActions(workId);
  useEscape(true, onClose);
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="更多操作" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 className="wb-h2">项目</h2>
          <button className="btn btn-ghost icon-btn" aria-label="关闭" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">
          <PrinterSelect stacked />
          <div className="wb-sheet-actions">
            <button className="btn" onClick={run(actions.undo)} disabled={!canUndo(parent)}>
              <Icon name="undo" /> 撤销
            </button>
            <button className="btn" onClick={run(() => void actions.save())}>
              <Icon name="save" /> 保存版本
            </button>
            <button className="btn" onClick={run(onPublish)}>
              <Icon name="share" /> 发布到社区
            </button>
          </div>
          <div className="wb-sheet-label">导出</div>
          <div className="wb-sheet-actions">
            {EXPORT_FORMATS.map((f) => (
              <button key={f.id} className="btn" onClick={run(() => void actions.exportAs(f.id))}>
                {f.name} <span className="muted wb-small">{f.hint}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
