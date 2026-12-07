// Top-level workbench actions shared by the desktop top bar and the phone overflow sheet.
import { useCallback, useState } from 'react';
import { platform, workbench } from '../../api';
import type { ExportFormat } from '../../api/types';
import { toast } from '../../store/toast';
import { useWorkbench } from '../../store/workbench';
import { downloadUrl } from './util';

export const EXPORT_FORMATS: Array<{ id: ExportFormat; name: string; hint: string }> = [
  { id: '3mf', name: '3MF', hint: '单位 + 摆放方向' },
  { id: 'stl', name: 'STL', hint: '通用' },
  { id: 'step', name: 'STEP', hint: '给 CAD' },
  { id: 'glb', name: 'GLB', hint: '网页 / AR 预览' },
];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useWorkbenchActions(workId: string) {
  const [busy, setBusy] = useState<'export' | 'save' | null>(null);

  const exportAs = useCallback(async (fmt: ExportFormat) => {
    const { projectId, viewRev, project, markExported, setFeedbackOpen } = useWorkbench.getState();
    const rev = viewRev?.rev ?? project?.head.rev;
    if (!projectId || rev === undefined) return;
    if (!(viewRev ?? project?.head)?.params.length) {
      toast('还没有模型可以导出', 'error');
      return;
    }
    setBusy('export');
    try {
      const { url, filename } = await workbench.exportFile(projectId, rev, fmt);
      downloadUrl(url, filename);
      toast(`已导出 ${filename}`);
      markExported(rev);
      setFeedbackOpen(true);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(null);
    }
  }, []);

  const save = useCallback(async () => {
    const { project, viewRev } = useWorkbench.getState();
    if (!project) return;
    const r = viewRev ?? project.head;
    setBusy('save');
    try {
      await platform.saveVersion(workId, {
        script: r.script,
        params: Object.fromEntries(r.params.map((p) => [p.name, p.value])),
        spec: project.spec,
        message: `v${r.rev} · ${r.note || '保存'}`,
        agentSessionId: r.rev,
      });
      toast(`已保存版本 v${r.rev}`);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(null);
    }
  }, [workId]);

  const undo = useCallback(() => {
    const { project, revert } = useWorkbench.getState();
    const parent = project?.head.parent;
    if (parent === null || parent === undefined || parent < 1) return;
    void revert(parent);
  }, []);

  return { exportAs, save, undo, busy };
}

export function canUndo(parent: number | null | undefined): boolean {
  return parent !== null && parent !== undefined && parent >= 1;
}
