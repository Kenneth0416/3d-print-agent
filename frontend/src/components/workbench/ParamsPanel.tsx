import { useState } from 'react';
import type { Param } from '../../api/types';
import { useWorkbench } from '../../store/workbench';
import { fmtNum, Icon } from './util';

export function ParamsPanel() {
  const params = useWorkbench((s) => s.project?.head.params ?? []);
  const headRev = useWorkbench((s) => s.project?.head.rev);
  const viewRevNo = useWorkbench((s) => s.viewRev?.rev);
  const running = useWorkbench((s) => s.running);
  const previewRev = useWorkbench((s) => s.previewRev);

  if (!params.length)
    return <div className="empty wb-small">还没有参数。先在对话里描述零件，AI 建模后这里会出现可拖动的尺寸。</div>;

  return (
    <div className="wb-panel-pad">
      <p className="wb-hint">拖动即时重算，不用再问 AI。锁定的尺寸 AI 不会改动。</p>
      {viewRevNo !== headRev && (
        <div className="wb-note">
          正在预览旧版本；参数对应最新版 v{headRev}。
          <button className="wb-rev-link" onClick={() => void previewRev(null)}>回到最新</button>
        </div>
      )}
      {running && <div className="wb-note"><span className="spinner wb-spin-xs" aria-hidden="true" /> AI 正在修改，参数暂时不能拖动</div>}
      <div className="wb-params">
        {params.map((p) => (
          <ParamRow key={p.name} p={p} disabled={running || !!p.locked} />
        ))}
      </div>
    </div>
  );
}

function ParamRow({ p, disabled }: { p: Param; disabled: boolean }) {
  const draft = useWorkbench((s) => s.draftParams[p.name]);
  const setDraft = useWorkbench((s) => s.setDraftParam);
  const commit = useWorkbench((s) => s.commitParams);
  const isPreview = useWorkbench((s) => s.viewRev?.rev !== s.project?.head.rev);
  const previewRev = useWorkbench((s) => s.previewRev);
  const value = draft ?? p.value;
  const min = p.min ?? Math.min(0, p.value);
  const max = p.max ?? Math.max(p.value * 2, 10);
  const step = p.step ?? 1;
  const id = `wb-param-${p.name}`;
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? String(fmtNum(value, 3));
  const setText = (v: string | null) => setTyped(v);

  const change = (v: number) => {
    if (isPreview) void previewRev(null);
    setDraft(p.name, v);
  };
  const commitText = () => {
    const n = parseFloat(text);
    setText(null);
    if (!Number.isFinite(n)) return;
    const v = Math.min(max, Math.max(min, n));
    if (v !== p.value) {
      setDraft(p.name, v);
      void commit();
    }
  };

  return (
    <div className={`wb-param ${p.locked ? 'is-locked' : ''}`}>
      <div className="wb-param-head">
        <label htmlFor={id} className="wb-param-label" title={p.description}>
          {p.label ?? p.name}
        </label>
        {p.locked && (
          <span className="wb-param-lock" title="已在需求卡锁定">
            <Icon name="lock" size={12} />
            <span className="sr-only">已锁定</span>
          </span>
        )}
        <span className="wb-param-num">
          <input
            className="mono"
            type="number"
            inputMode="decimal"
            value={text}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            aria-label={`${p.label ?? p.name}数值`}
            onChange={(e) => setText(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => e.key === 'Enter' && commitText()}
          />
          {p.unit && <span className="muted">{p.unit}</span>}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => change(parseFloat(e.target.value))}
        onPointerUp={() => void commit()}
        onTouchEnd={() => void commit()}
        onKeyUp={(e) => ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key) && void commit()}
        onBlur={() => void commit()}
      />
    </div>
  );
}
