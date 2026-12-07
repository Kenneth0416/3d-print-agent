import { useEffect, useMemo, useRef } from 'react';
import { ModelThumb } from '../viewer/ModelThumb';
import type { RevisionSummary } from '../../api/types';
import { useWorkbench } from '../../store/workbench';
import { fmtGrams, fmtMinutes, Icon } from './util';

/** Latest candidate group with ≥ 2 options, if any. */
export function useLatestCandidateGroup(): { group: string; revs: number[] } | null {
  const revisions = useWorkbench((s) => s.revisions);
  return useMemo(() => {
    const groups = new Map<string, { revs: number[]; last: number }>();
    for (const r of revisions) {
      if (!r.candidate) continue;
      const g = groups.get(r.candidate.group) ?? { revs: [], last: 0 };
      g.revs.push(r.rev);
      g.last = Math.max(g.last, r.rev);
      groups.set(r.candidate.group, g);
    }
    let best: { group: string; revs: number[]; last: number } | null = null;
    for (const [group, g] of groups) if (g.revs.length >= 2 && (!best || g.last > best.last)) best = { group, ...g };
    return best ? { group: best.group, revs: best.revs.sort((a, b) => a - b) } : null;
  }, [revisions]);
}

export function VersionStrip({ layout = 'strip' }: { layout?: 'strip' | 'list' }) {
  const revisions = useWorkbench((s) => s.revisions);
  const viewRevNo = useWorkbench((s) => s.viewRev?.rev);
  const compare = useWorkbench((s) => s.compare);
  const setComparing = useWorkbench((s) => s.setComparing);
  const latestGroup = useLatestCandidateGroup();
  const scroller = useRef<HTMLDivElement>(null);

  const sorted = useMemo(() => [...revisions].sort((a, b) => a.rev - b.rev), [revisions]);
  const ordered = layout === 'list' ? [...sorted].reverse() : sorted;

  // Keep the active card visible in the horizontal strip.
  useEffect(() => {
    const box = scroller.current;
    if (!box || layout !== 'strip') return;
    const el = box.querySelector<HTMLElement>('[data-active="true"]');
    if (!el) return;
    const left = el.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + el.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollTo({ left: left - 12, behavior: 'smooth' });
  }, [viewRevNo, revisions.length, layout]);

  return (
    <section className={`wb-versions wb-versions-${layout}`} aria-label="版本">
      <div className="wb-versions-head">
        <span className="wb-versions-title">版本</span>
        <span className="muted wb-small wb-versions-hint">
          {latestGroup ? '候选方案：点击预览，在“方案对比”里选一个' : '点击预览 · 可回退或加入对比'}
        </span>
        <div className="wb-grow" />
        {latestGroup && (
          <button className="btn btn-sm" onClick={() => setComparing({ revs: latestGroup.revs, group: latestGroup.group })}>
            <Icon name="compare" size={12} /> 方案对比
          </button>
        )}
        {compare.length >= 2 && (
          <button className="btn btn-sm btn-primary" onClick={() => setComparing({ revs: compare })}>
            对比 {compare.length} 个版本
          </button>
        )}
      </div>
      {ordered.length === 0 ? (
        <div className="muted wb-small wb-versions-empty">还没有版本。</div>
      ) : (
        <div className="wb-versions-scroll" ref={scroller}>
          {ordered.map((r) => (
            <VersionCard key={r.rev} r={r} active={r.rev === viewRevNo} />
          ))}
        </div>
      )}
    </section>
  );
}

function VersionCard({ r, active }: { r: RevisionSummary; active: boolean }) {
  const headRev = useWorkbench((s) => s.project?.head.rev);
  const inCompare = useWorkbench((s) => s.compare.includes(r.rev));
  const previewRev = useWorkbench((s) => s.previewRev);
  const revert = useWorkbench((s) => s.revert);
  const toggleCompare = useWorkbench((s) => s.toggleCompare);
  const isHead = r.rev === headRev;
  const ok = r.check_status === 'pass';
  const mark = r.check_status === 'pending' ? '…' : ok ? '✓' : r.check_status === 'fail' ? '✗' : '!';
  const markCls = r.check_status === 'pending' ? 'muted' : ok ? 'ok' : r.check_status === 'fail' ? 'err' : 'warn';

  return (
    <div className={`wb-vcard ${active ? 'is-active' : ''} ${r.candidate ? 'is-cand' : ''}`} data-active={active}>
      <button className="wb-vcard-main" aria-pressed={active} onClick={() => void previewRev(r.rev)} aria-label={`预览 v${r.rev}：${r.note}`}>
        <ModelThumb glbUrl={r.glb_url} thumbUrl={r.thumb_url} width={134} height={64} alt={`v${r.rev} 缩略图`} className="wb-vcard-thumb" />
        <span className="wb-vcard-info">
          <span className="wb-vcard-title">
            <b>v{r.rev}</b>
            {isHead && <span className="chip chip-accent">当前</span>}
            <span className={`wb-vcard-mark wb-c-${markCls}`} aria-label={`检查：${r.check_status}`}>{mark}</span>
          </span>
          <span className="wb-vcard-note" title={r.note}>{r.candidate?.label ?? r.note}</span>
          <span className="wb-vcard-meta mono">
            {fmtGrams(r.stats.grams)} · {fmtMinutes(r.stats.print_minutes)}
          </span>
          {r.candidate && <span className="chip chip-warn wb-vcard-badge">候选</span>}
        </span>
      </button>
      <div className="wb-vcard-actions">
        <button className="wb-mini" disabled={isHead} onClick={() => void revert(r.rev)} title="恢复为最新版本" aria-label={`恢复 v${r.rev}`}>
          <Icon name="undo" size={12} />
          <span>恢复</span>
        </button>
        <button className={`wb-mini ${inCompare ? 'is-on' : ''}`} aria-pressed={inCompare} onClick={() => toggleCompare(r.rev)} title="加入对比（最多 3 个）" aria-label={`把 v${r.rev} 加入对比`}>
          <Icon name="compare" size={12} />
          <span>对比</span>
        </button>
      </div>
    </div>
  );
}
