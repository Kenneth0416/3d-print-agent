import { useMemo, type ReactNode } from 'react';
import { toast } from '../../store/toast';
import { useWorkbench } from '../../store/workbench';
import { Icon } from './util';

const KEYWORDS = new Set(['export', 'import', 'let', 'const', 'fn', 'def', 'for', 'in', 'if', 'else', 'return', 'true', 'false', 'units', 'param']);
const TOKEN = /(\/\/.*$|#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(\|>|=>|\|)/g;

function highlight(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of line.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push(line.slice(last, i));
    const [tok, comment, str, num, word, op] = m;
    if (comment) out.push(<span key={k++} className="wb-tk-c">{tok}</span>);
    else if (str) out.push(<span key={k++} className="wb-tk-s">{tok}</span>);
    else if (num) out.push(<span key={k++} className="wb-tk-n">{tok}</span>);
    else if (word && KEYWORDS.has(word)) out.push(<span key={k++} className="wb-tk-k">{tok}</span>);
    else if (word && line[i + tok.length] === '(') out.push(<span key={k++} className="wb-tk-f">{tok}</span>);
    else if (op) out.push(<span key={k++} className="wb-tk-o">{tok}</span>);
    else out.push(tok);
    last = i + tok.length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function CodePanel() {
  const rev = useWorkbench((s) => s.viewRev ?? s.project?.head ?? null);
  const script = rev?.script ?? '';
  const lines = useMemo(() => script.split('\n'), [script]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(script);
      toast('已复制代码');
    } catch {
      toast('复制失败，请手动选择', 'error');
    }
  };

  if (!rev) return null;
  return (
    <div className="wb-panel-pad wb-code-wrap">
      <div className="wb-code-head">
        <span className="muted wb-small">v{rev.rev} · Forma-Pipe（只读）</span>
        <button className="btn btn-sm" onClick={() => void copy()} disabled={!script}>
          <Icon name="copy" size={12} /> 复制
        </button>
      </div>
      <pre className="wb-code" aria-label="Forma-Pipe 代码" tabIndex={0}>
        <code>
          {lines.map((l, i) => (
            <span key={i} className="wb-code-line">
              <span className="wb-code-ln" aria-hidden="true">{i + 1}</span>
              <span className="wb-code-src">{highlight(l)}{'\n'}</span>
            </span>
          ))}
        </code>
      </pre>
      <p className="muted wb-small">代码由 AI 生成，参数改动会直接写进上面的参数行。</p>
    </div>
  );
}
