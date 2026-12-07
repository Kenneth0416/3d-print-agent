import { useState } from 'react';
import type { AcceptanceItem, Dimension, Spec, SpecProposal } from '../../api/types';
import { useWorkbench } from '../../store/workbench';
import { fmtNum, Icon } from './util';

export function SpecCard({ defaultOpen = true }: { defaultOpen?: boolean }) {
  const spec = useWorkbench((s) => s.project?.spec);
  const proposals = useWorkbench((s) => s.project?.proposals);
  const acceptance = useWorkbench((s) => s.project?.head.acceptance);
  const [open, setOpen] = useState(defaultOpen);
  if (!spec) return null;
  const pending = (proposals ?? []).filter((p) => p.status === 'pending');
  const nLocked = spec.dimensions.filter((d) => d.locked).length;
  const empty = !spec.purpose && !spec.dimensions.length;
  const failed = (acceptance ?? []).filter((a) => !a.pass).length;

  return (
    <section className="wb-spec" aria-label="需求卡">
      <button className="wb-spec-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="wb-spec-title">
          <Icon name="down" size={12} className={open ? '' : 'wb-rot-90'} />
          需求卡
          {pending.length > 0 && <span className="chip chip-accent">{pending.length} 条待确认</span>}
        </span>
        <span className="muted wb-small">
          {empty ? '待 AI 起草' : `${nLocked} 项已锁定`}
          {failed > 0 && <span className="wb-c-err"> · {failed} 项未达标</span>}
        </span>
      </button>
      {pending.map((p) => (
        <ProposalCard key={p.id} proposal={p} />
      ))}
      {open && (empty ? <p className="wb-spec-empty muted">还没有需求卡。描述你的零件后，AI 会先起草尺寸、配合件和用途，你确认后再建模。</p> : <SpecBody spec={spec} acceptance={acceptance ?? []} />)}
    </section>
  );
}

function SpecBody({ spec, acceptance }: { spec: Spec; acceptance: AcceptanceItem[] }) {
  const updateSpec = useWorkbench((s) => s.updateSpec);
  const patchDim = (id: string, patch: Partial<Dimension>) =>
    void updateSpec({ ...spec, dimensions: spec.dimensions.map((d) => (d.id === id ? { ...d, ...patch } : d)) });

  return (
    <div className="wb-spec-body">
      {spec.purpose && (
        <div className="wb-spec-purpose">
          <span className="muted">用途：</span>
          {spec.purpose}
        </div>
      )}
      {spec.dimensions.length > 0 && (
        <ul className="wb-dims" aria-label="关键尺寸">
          {spec.dimensions.map((d) => (
            <DimRow key={d.id} dim={d} acc={acceptance.find((a) => a.id === d.id)} onPatch={(p) => patchDim(d.id, p)} />
          ))}
        </ul>
      )}
      {spec.mating.length > 0 && (
        <div className="wb-spec-row">
          <span className="wb-spec-k">配合件</span>
          <span className="wb-spec-v">
            {spec.mating.map((m) => (
              <span key={m.id} className="wb-mating" title={m.description}>
                {m.label}
                {m.description && <span className="muted"> · {m.description}</span>}
              </span>
            ))}
          </span>
        </div>
      )}
      {spec.loads && (
        <div className="wb-spec-row">
          <span className="wb-spec-k">受力</span>
          <span className="wb-spec-v">
            {spec.loads} <span className="chip chip-warn">仅供 AI 参考，未验证</span>
          </span>
        </div>
      )}
      {spec.constraints.min_wall_mm !== undefined && (
        <div className="wb-spec-row">
          <span className="wb-spec-k">最小壁厚</span>
          <span className="wb-spec-v mono">≥ {spec.constraints.min_wall_mm} mm</span>
        </div>
      )}
      {spec.notes && (
        <div className="wb-spec-row">
          <span className="wb-spec-k">备注</span>
          <span className="wb-spec-v">{spec.notes}</span>
        </div>
      )}
    </div>
  );
}

function DimRow({ dim, acc, onPatch }: { dim: Dimension; acc?: AcceptanceItem; onPatch(p: Partial<Dimension>): void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(String(dim.target_mm));
  const commit = () => {
    setEditing(false);
    const n = parseFloat(val);
    if (Number.isFinite(n) && n > 0 && n !== dim.target_mm) onPatch({ target_mm: n });
  };
  return (
    <li className="wb-dim">
      <span className="wb-spec-k">{dim.label}</span>
      <span className="wb-spec-v mono">
        {editing ? (
          <input
            className="input wb-dim-input"
            type="number"
            inputMode="decimal"
            step="any"
            value={val}
            aria-label={`${dim.label}目标值（mm）`}
            autoFocus
            onChange={(e) => setVal(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') {
                e.stopPropagation();
                setVal(String(dim.target_mm));
                setEditing(false);
              }
            }}
          />
        ) : (
          <button
            className="wb-dim-val"
            onClick={() => {
              setVal(String(dim.target_mm));
              setEditing(true);
            }}
            aria-label={`编辑${dim.label}，当前 ${dim.target_mm} mm`}
            title="点击修改目标值"
          >
            {fmtNum(dim.target_mm)} ± {fmtNum(dim.tol_mm)} mm
          </button>
        )}
      </span>
      {acc && (
        <span
          className={`wb-acc ${acc.pass ? 'wb-c-ok' : 'wb-c-err'}`}
          title={`实测 ${acc.measured ?? '—'} mm，要求 ${acc.expected}${acc.message ? '：' + acc.message : ''}`}
          aria-label={acc.pass ? '达标' : `未达标，实测 ${acc.measured ?? '—'} mm`}
        >
          {acc.pass ? '✓' : '✗'}
        </span>
      )}
      <button
        className={`wb-lock ${dim.locked ? 'is-on' : ''}`}
        aria-pressed={dim.locked}
        aria-label={`${dim.locked ? '解锁' : '锁定'}${dim.label}`}
        title={dim.locked ? '已锁定：AI 不会改动' : '未锁定'}
        onClick={() => onPatch({ locked: !dim.locked })}
      >
        <Icon name={dim.locked ? 'lock' : 'unlock'} size={13} />
      </button>
    </li>
  );
}

function patchSummary(patch: SpecProposal['patch']): string[] {
  const out: string[] = [];
  if (patch.purpose) out.push(`用途：${patch.purpose}`);
  for (const d of patch.dimensions ?? []) out.push(`${d.label} ${fmtNum(d.target_mm)} ± ${fmtNum(d.tol_mm)} mm${d.locked ? '（锁定）' : ''}`);
  for (const m of patch.mating ?? []) out.push(`配合件：${m.label}`);
  if (patch.loads) out.push(`受力：${patch.loads}`);
  if (patch.constraints?.min_wall_mm !== undefined) out.push(`最小壁厚 ≥ ${patch.constraints.min_wall_mm} mm`);
  if (patch.notes) out.push(`备注：${patch.notes}`);
  return out;
}

function ProposalCard({ proposal }: { proposal: SpecProposal }) {
  const answer = useWorkbench((s) => s.answerProposal);
  const [busy, setBusy] = useState(false);
  const act = async (accept: boolean) => {
    setBusy(true);
    await answer(proposal, accept);
    setBusy(false);
  };
  return (
    <div className="wb-proposal" role="group" aria-label="AI 起草的需求卡修改">
      <div className="wb-proposal-head">
        <Icon name="spark" size={13} /> AI 起草的需求
      </div>
      {proposal.reason && <p className="wb-proposal-reason">{proposal.reason}</p>}
      <ul className="wb-proposal-list">
        {patchSummary(proposal.patch).map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
      <div className="wb-proposal-actions">
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act(true)}>接受</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => void act(false)}>拒绝</button>
      </div>
    </div>
  );
}
