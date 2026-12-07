// /w/:workId — the chat-driven parametric modeling workbench.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { platform } from '../api';
import type { Spec } from '../api/types';
import { useDevice } from '../hooks/useMedia';
import { useWorkbench } from '../store/workbench';
import { Chat } from '../components/workbench/Chat';
import { CompareModal } from '../components/workbench/CompareModal';
import { FeedbackCard } from '../components/workbench/FeedbackCard';
import { PublishModal } from '../components/workbench/PublishModal';
import { PanelBody, RightPanel, tabKeys, useIssueCount } from '../components/workbench/RightPanel';
import { SpecCard } from '../components/workbench/SpecCard';
import { TopBar } from '../components/workbench/TopBar';
import { VersionStrip } from '../components/workbench/VersionStrip';
import { ViewerPane } from '../components/workbench/ViewerPane';
import { useEscape } from '../components/workbench/util';
import '../components/workbench/workbench.css';

type PhonePanel = 'chat' | 'params' | 'check' | 'code' | 'versions';
const PHONE_TABS: Array<{ id: PhonePanel; label: string }> = [
  { id: 'chat', label: '对话' },
  { id: 'params', label: '参数' },
  { id: 'check', label: '检查' },
  { id: 'code', label: '代码' },
  { id: 'versions', label: '版本' },
];

export default function Workbench() {
  const { workId = '' } = useParams();
  const [search, setSearch] = useSearchParams();
  const device = useDevice();
  const loading = useWorkbench((s) => s.loading);
  const error = useWorkbench((s) => s.error);
  const hasProject = useWorkbench((s) => !!s.project);
  const title = useWorkbench((s) => s.project?.title);
  const [publishing, setPublishing] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!workId) return;
    let alive = true;
    const { open, close } = useWorkbench.getState();
    // /new hands over the first prompt and printer via the query; consume it once.
    const first = { prompt: search.get('prompt') ?? undefined, printer: search.get('printer') ?? undefined, material: search.get('material') ?? undefined };
    if (first.prompt || first.printer || first.material) setSearch({}, { replace: true });
    platform
      .getWork(workId)
      .then((w) => {
        // Seed a new agent project from the work's saved version (import, duplicate, remix).
        const v = w.currentVersion;
        const spec = v && Array.isArray((v.spec as { dimensions?: unknown }).dimensions) ? (v.spec as unknown as Spec) : undefined;
        return { title: w.title, script: v?.script || undefined, spec, savedAt: v?.createdAt, savedLabel: v ? `版本 #${v.number}` : undefined };
      })
      .catch(() => ({ title: undefined }))
      .then((seed) => {
        if (alive) void open(workId, { ...seed, ...first });
      });
    return () => {
      alive = false;
      close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, retry]);

  useEffect(() => {
    const prev = document.title;
    document.title = `${title || '工作台'} · forma`;
    return () => {
      document.title = prev;
    };
  }, [title]);

  const drawerOpen = drawer && device === 'tablet';
  const closeDrawer = useCallback(() => setDrawer(false), []);
  useEscape(drawerOpen, closeDrawer);

  if (!hasProject) {
    return (
      <div className="wb wb-status-page">
        {error ? (
          <div className="empty">
            <b>打不开这个项目</b>
            <span>{error}</span>
            <div className="wb-row">
              <Link to="/works" className="btn">返回我的作品</Link>
              <button className="btn btn-primary" onClick={() => setRetry((n) => n + 1)}>重试</button>
            </div>
          </div>
        ) : (
          <div className="empty">
            <span className="spinner" aria-hidden="true" />
            <span>{loading ? '正在打开项目…' : '加载中…'}</span>
          </div>
        )}
      </div>
    );
  }

  const openPublish = () => setPublishing(true);

  return (
    <div className={`wb wb-${device}`}>
      <TopBar workId={workId} device={device} onPublish={openPublish} onOpenPanel={() => setDrawer(true)} />
      {device === 'phone' ? (
        <PhoneLayout />
      ) : (
        <main className="wb-main">
          <aside className="wb-left" aria-label="需求与对话">
            <SpecCard />
            <Chat />
          </aside>
          <section className="wb-center" aria-label="3D 视口与版本">
            <ViewerPane />
            <VersionStrip />
          </section>
          {device === 'desktop' && (
            <aside className="wb-rightcol" aria-label="属性">
              <RightPanel />
            </aside>
          )}
        </main>
      )}
      {drawerOpen && (
        <div className="wb-drawer-wrap">
          <div className="wb-drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />
          <aside className="wb-drawer" role="dialog" aria-modal="true" aria-label="参数、检查与代码">
            <RightPanel onClose={closeDrawer} onLocate={closeDrawer} />
          </aside>
        </div>
      )}
      <FeedbackCard />
      <CompareModal />
      {publishing && <PublishModal workId={workId} onClose={() => setPublishing(false)} />}
    </div>
  );
}

function PhoneLayout() {
  const [panel, setPanel] = useState<PhonePanel>('chat');
  const issues = useIssueCount();
  const running = useWorkbench((s) => s.running);

  // When the agent starts working, show the conversation so the user sees progress.
  const [wasRunning, setWasRunning] = useState(running);
  if (running !== wasRunning) {
    setWasRunning(running);
    if (running && (panel === 'check' || panel === 'params')) setPanel('chat');
  }

  const locate = () => document.querySelector('.wb-phone-viewer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  return (
    <>
      <div className="wb-phone-viewer">
        <ViewerPane compact />
      </div>
      <div className="wb-seg" role="tablist" aria-label="面板" onKeyDown={tabKeys(PHONE_TABS.map((t) => t.id), panel, setPanel)}>
        {PHONE_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`wb-ptab-${t.id}`}
            aria-selected={panel === t.id}
            aria-controls="wb-ppanel"
            tabIndex={panel === t.id ? 0 : -1}
            className={panel === t.id ? 'is-on' : ''}
            onClick={() => setPanel(t.id)}
          >
            {t.label}
            {t.id === 'check' && issues > 0 && <span className="wb-count">{issues}</span>}
            {t.id === 'chat' && running && panel !== 'chat' && <span className="wb-dot" aria-label="AI 正在运行" />}
          </button>
        ))}
      </div>
      <div className="wb-phone-panel" id="wb-ppanel" role="tabpanel" aria-labelledby={`wb-ptab-${panel}`}>
        {panel === 'chat' ? (
          <div className="wb-left">
            <SpecCard defaultOpen={false} />
            <Chat compact />
          </div>
        ) : panel === 'versions' ? (
          <VersionStrip layout="list" />
        ) : (
          <div className="wb-phone-scroll">
            <PanelBody tab={panel} onLocate={locate} />
          </div>
        )}
      </div>
    </>
  );
}
