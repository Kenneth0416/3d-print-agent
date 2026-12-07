// Top-level workbench actions shared by the desktop top bar and the phone overflow sheet.
import { useCallback, useState } from 'react';
import { platform, workbench } from '../../api';
import type { ExportFormat } from '../../api/types';
import type { FileKind, Version } from '../../api/platformTypes';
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

  /**
   * 保存版本: stores the revision on screen as an immutable platform Version
   * (POST /api/works/:id/versions), then uploads the backend's thumb.png / model.glb to it.
   */
  const save = useCallback(async (): Promise<Version | null> => {
    const { project, viewRev } = useWorkbench.getState();
    if (!project) return null;
    const r = viewRev ?? project.head;
    setBusy('save');
    try {
      const v = await platform.createVersion(workId, {
        script: r.script,
        // The contract stores parameter overrides; fall back to every value if the revision has none.
        params: Object.keys(r.overrides ?? {}).length ? { ...r.overrides } : Object.fromEntries(r.params.map((p) => [p.name, p.value])),
        spec: { ...project.spec, printer: project.printer, material: project.material },
        message: `工作台 v${r.rev} · ${r.note || '保存'}`,
        // docs/api.md: agentSessionId carries the backend revision number.
        agentSessionId: String(r.rev),
      });
      let failed = 0;
      // The mock workbench has no real PNG/GLB files, so uploads only happen against the backend.
      if (platform.mode === 'http') {
        const uploads: Array<[FileKind, string | undefined, string]> = [
          ['thumbnail', r.thumb_url, 'thumb.png'],
          ['glb', r.glb_url, 'model.glb'],
        ];
        for (const [kind, url, filename] of uploads) {
          if (!url) continue;
          try {
            const objectUrl = await workbench.authedBlobUrl(url);
            let blob: Blob;
            try {
              blob = await (await fetch(objectUrl)).blob();
            } finally {
              if (objectUrl !== url && objectUrl.startsWith('blob:')) URL.revokeObjectURL(objectUrl);
            }
            await platform.uploadVersionFile(workId, v.id, kind, blob, filename);
          } catch {
            failed += 1;
          }
        }
      }
      toast(failed ? `已保存为版本 v${v.number}，但有 ${failed} 个文件上传失败` : `已保存为版本 v${v.number}`, failed ? 'error' : undefined);
      return v;
    } catch (e) {
      toast(errText(e), 'error');
      return null;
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
