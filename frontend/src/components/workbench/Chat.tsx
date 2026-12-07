import { AuthedImg } from '../AuthedImg';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { ChatMessage, ToolCall } from '../../api/types';
import { useWorkbench, type LiveStep } from '../../store/workbench';
import { Icon, toolName } from './util';

const QUICK = ['孔改成 M5', '立板高 60', '加两条加强筋', '加厚', '给我 3 个方案'];
const EXAMPLES = [
  '做一个 L 形支架，把 25 mm 厚的木搁板固定在墙上。底板 80×40，4 个 M4 螺丝孔，单个承重 3 kg 左右。',
  '做一个 60×30 的平板垫片，2 个 M3 孔',
  '做一个墙面挂钩支架，底板 100×40，立板高 70',
];

export function Chat({ compact }: { compact?: boolean }) {
  const messages = useWorkbench((s) => s.messages);
  const live = useWorkbench((s) => s.live);
  const running = useWorkbench((s) => s.running);
  const hasModel = useWorkbench((s) => (s.project?.head.params.length ?? 0) > 0);
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const empty = messages.length === 0 && !live && !hasModel;

  // Auto-scroll while the user is near the bottom.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current && !empty) el.scrollTop = el.scrollHeight;
  }, [messages, live, running, empty]);

  return (
    <div className="wb-chat">
      <div
        className="wb-chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        aria-label="对话"
        role="log"
      >
        {empty ? (
          <Welcome />
        ) : (
          messages.map((m) => <Message key={m.id} m={m} />)
        )}
        {live ? <LiveRunView /> : running && <div className="wb-thinking"><span className="spinner wb-spin-sm" aria-hidden="true" /> 正在思考…</div>}
      </div>
      <ChatInput compact={compact} showQuick={!empty} />
    </div>
  );
}

function Welcome() {
  const send = useWorkbench((s) => s.send);
  return (
    <div className="wb-welcome">
      <div className="wb-welcome-mark"><Icon name="logo" size={22} /></div>
      <h2 className="wb-h2">描述你要打印的零件</h2>
      <p className="muted">先说清楚尺寸和用途。AI 会起草需求卡、生成参数化模型，并自动做可打印性检查。</p>
      <div className="wb-examples">
        {EXAMPLES.map((t) => (
          <button key={t} className="wb-example" onClick={() => void send(t)}>
            {t}
          </button>
        ))}
      </div>
    </div>
  );
}

function Message({ m }: { m: ChatMessage }) {
  if (m.role === 'user') return <div className="wb-bubble">{m.text}</div>;
  return (
    <div className="wb-ai">
      {m.tools && m.tools.length > 0 && <StepLog steps={m.tools} />}
      {m.text && <div className="wb-ai-text">{m.text}</div>}
    </div>
  );
}

function StepLog({ steps }: { steps: Array<ToolCall | LiveStep> }) {
  const previewRev = useWorkbench((s) => s.previewRev);
  return (
    <ol className="wb-steps" aria-label="执行步骤">
      {steps.map((s) => {
        const running = 'running' in s && s.running;
        return (
          <li key={s.call_id} className="wb-step">
            <span className={`wb-step-mark ${running ? '' : s.ok ? 'wb-c-ok' : 'wb-c-err'}`} aria-label={running ? '进行中' : s.ok ? '成功' : '失败'}>
              {running ? <span className="spinner wb-spin-xs" aria-hidden="true" /> : s.ok ? '✓' : '✗'}
            </span>
            <span className="wb-step-text">
              <span className="wb-step-tool">{toolName(s.tool)}</span> {s.label}
              {s.summary && <span className="muted"> · {s.summary.replace(/^v\d+\s*·?\s*/, '')}</span>}
              {s.rev !== undefined && (
                <button className="wb-rev-link" onClick={() => void previewRev(s.rev!)} aria-label={`预览 v${s.rev}`}>
                  v{s.rev}
                </button>
              )}
              {s.image_url && <AuthedImg src={s.image_url} alt={`${s.label} 渲染图`} className="wb-step-img" />}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function LiveRunView() {
  const live = useWorkbench((s) => s.live)!;
  return (
    <div className="wb-ai">
      {live.steps.length > 0 ? <StepLog steps={live.steps} /> : !live.text && <div className="wb-thinking"><span className="spinner wb-spin-sm" aria-hidden="true" /> {live.kind === 'candidates' ? '正在并行生成方案…' : '正在思考…'}</div>}
      <div className="wb-ai-text" aria-live="polite" aria-atomic="false">
        {live.text}
        {live.text && <span className="wb-caret" aria-hidden="true" />}
      </div>
    </div>
  );
}

function ChatInput({ compact, showQuick }: { compact?: boolean; showQuick: boolean }) {
  const send = useWorkbench((s) => s.send);
  const abort = useWorkbench((s) => s.abort);
  const askCandidates = useWorkbench((s) => s.askCandidates);
  const running = useWorkbench((s) => s.running);
  const selection = useWorkbench((s) => s.selection);
  const setSelection = useWorkbench((s) => s.setSelection);
  const [text, setText] = useState('');
  const taRef = useRef<HTMLTextAreaElement>(null);

  // Grow the textarea with its content (up to a few lines).
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }, [text]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const t = text.trim();
    if (!t || running) return;
    setText('');
    void send(t);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME
    e.preventDefault();
    submit();
  };

  return (
    <div className="wb-input-wrap">
      {showQuick && (
        <div className={`wb-quick ${compact ? 'wb-quick-scroll' : ''}`} aria-label="快捷指令">
          {(compact ? QUICK : QUICK.filter((q) => !q.includes('方案'))).map((q) => (
            <button key={q} className="wb-quick-chip" disabled={running} onClick={() => (q.includes('方案') ? void askCandidates(3) : void send(q))}>
              {q}
            </button>
          ))}
        </div>
      )}
      <form className="wb-input" onSubmit={submit}>
        {selection && (
          <div className="wb-sel">
            <span className="chip chip-accent">已选中：{selection.label}</span>
            <button type="button" className="wb-sel-x" aria-label="取消选中" onClick={() => setSelection(null)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        )}
        <label htmlFor="wb-prompt" className="sr-only">描述你想要的修改</label>
        <textarea
          id="wb-prompt"
          ref={taRef}
          rows={compact ? 1 : 2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder={running ? 'AI 正在修改模型…' : '描述修改，例如：孔改成 M5、立板高 60'}
          enterKeyHint="send"
        />
        <div className="wb-input-bar">
          {!compact && showQuick && (
            <button type="button" className="btn btn-sm" disabled={running} onClick={() => void askCandidates(3)}>
              给我 3 个方案
            </button>
          )}
          <div className="wb-grow" />
          {running ? (
            <button type="button" className="wb-send wb-stop" aria-label="停止" onClick={() => void abort()}>
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button type="submit" className="wb-send" aria-label="发送" disabled={!text.trim()}>
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
