import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { platform, workbench, type MaterialInfo, type PrinterInfo } from '../api';
import { AppShell } from '../components/AppShell';
import { errMsg } from './auth/Login';
import { workHref } from './MyWorks';
import './pages.css';

const EXAMPLES = [
  '一个搁板 L 形支架，承重 5 kg，两颗 M4 螺丝固定',
  '适配宜家抽屉的分格收纳盒，3×2 格',
  '桌底线缆整理槽，长 180 mm，开口朝下',
  '20 mm 水管卡扣，单孔 M4 沉头',
  '树莓派 5 外壳，顶部散热格栅',
  '燃气灶旋钮替换件，D 形轴 6 mm',
];

/** First clause of the prompt, as a short title. */
function titleFrom(text: string) {
  const first = text.trim().split(/[，。,.;；\n]/)[0]?.trim() ?? '';
  const t = first.replace(/^(帮我|请|我想|我要)?(做|画|设计|建模)?(一个|一只|一款)?/, '').trim() || first;
  return (t.length > 24 ? t.slice(0, 24) + '…' : t) || '未命名零件';
}

export default function NewWork() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [text, setText] = useState(sp.get('prompt') ?? '');
  const [printer, setPrinter] = useState('');
  const [material, setMaterial] = useState('');
  const [opts, setOpts] = useState<{ printers: PrinterInfo[]; materials: MaterialInfo[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    workbench.printers().then(setOpts).catch(() => setOpts({ printers: [], materials: [] }));
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const prompt = text.trim();
    if (prompt.length < 4) return setErr('多描述一点：它是什么、大概多大、怎么固定？');
    setErr('');
    setBusy(true);
    try {
      const w = await platform.createWork({ title: titleFrom(prompt), description: prompt });
      const q = new URLSearchParams({ prompt });
      if (printer) q.set('printer', printer);
      if (material) q.set('material', material);
      nav(`${workHref(w)}?${q}`);
    } catch (e2) {
      setErr(errMsg(e2, '创建失败'));
      setBusy(false);
    }
  }

  return (
    <AppShell title="新建零件" narrow>
      <div className="pg-head">
        <div>
          <h1>你想做什么？</h1>
          <p className="pg-sub">用一句话描述零件的用途、尺寸和安装方式，forma 会先确认需求，再生成可打印的模型。</p>
        </div>
      </div>
      <form className="card pg-card pg-new" onSubmit={submit} noValidate>
        <label className="field">
          <span>描述</span>
          <textarea
            className="textarea"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：一个搁板 L 形支架，承重 5 kg，两颗 M4 螺丝固定"
            aria-invalid={!!err}
            aria-describedby="nw-msg"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
            }}
          />
          <span id="nw-msg" className={err ? 'pg-err' : 'pg-hint'}>{err || 'Ctrl / ⌘ + Enter 快速开始'}</span>
        </label>
        <div>
          <p className="pg-hint" style={{ margin: '0 0 6px' }}>试试这些：</p>
          <div className="pg-examples">
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className="pg-chipbtn" aria-pressed={text === x} onClick={() => setText(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
        <div className="pg-two">
          <label className="field">
            <span>打印机（可选）</span>
            <select className="select input" value={printer} onChange={(e) => setPrinter(e.target.value)} disabled={!opts}>
              <option value="">稍后再选</option>
              {opts?.printers.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>材料（可选）</span>
            <select className="select input" value={material} onChange={(e) => setMaterial(e.target.value)} disabled={!opts}>
              <option value="">稍后再选</option>
              {opts?.materials.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="pg-card-foot">
          <Link to="/works" className="btn btn-ghost">取消</Link>
          <button className="btn btn-primary" disabled={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {busy ? '创建中…' : '开始建模'}
          </button>
        </div>
      </form>
      <p className="pg-hint">
        不知道从哪开始？去 <Link to="/community">社区</Link> 找一个相近的作品 Remix，只改几个参数就能打印。
      </p>
    </AppShell>
  );
}
