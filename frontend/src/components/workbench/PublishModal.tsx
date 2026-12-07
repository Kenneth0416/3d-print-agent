// The workbench's 发布 dialog: the shared publish form (version, license, Remix permission…), plus a
// shortcut that saves the model on screen as a new version first.
import { PublishDialog } from '../../pages/PublishDialog';
import { useWorkbenchActions } from './actions';

export function PublishModal({ workId, onClose }: { workId: string; onClose(): void }) {
  const { save } = useWorkbenchActions(workId);
  return <PublishDialog workId={workId} onClose={onClose} onSaveFirst={save} />;
}
