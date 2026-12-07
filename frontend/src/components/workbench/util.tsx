// Shared helpers for the workbench: formatting, small hooks and inline icons.
import { useEffect, type ReactNode, type RefObject } from 'react';
import type { CheckReport, Severity } from '../../api/types';

export function fmtMinutes(min?: number): string {
  if (min === undefined || min === null || !Number.isFinite(min)) return '—';
  const m = Math.max(0, Math.round(min));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

export function fmtGrams(g?: number): string {
  if (g === undefined || g === null || !Number.isFinite(g)) return '—';
  return `${g >= 100 ? Math.round(g) : Math.round(g * 10) / 10} g`;
}

export function fmtNum(n: number, digits = 2): string {
  return String(Math.round(n * 10 ** digits) / 10 ** digits);
}

export function fmtBBox(b?: [number, number, number]): string {
  if (!b) return '—';
  return b.map((v) => fmtNum(v, 1)).join(' × ') + ' mm';
}

export const STATUS_LABEL: Record<CheckReport['status'], string> = { pass: '可打印', warn: '有提醒', fail: '需处理', pending: '检查中' };
export const STATUS_CLASS: Record<CheckReport['status'], string> = { pass: 'ok', warn: 'warn', fail: 'err', pending: 'muted' };
export const SEVERITY_LABEL: Record<Severity, string> = { error: '错误', warning: '提醒', info: '提示' };

export function statusText(c: Pick<CheckReport, 'status' | 'issues'> | null | undefined): string {
  if (!c) return '—';
  if (c.status === 'pass') return c.issues.length ? `可打印 · ${c.issues.length} 条提示` : '可打印';
  if (c.status === 'pending') return '检查中…';
  const n = c.issues.filter((i) => i.severity !== 'info').length;
  return `${n || c.issues.length} 项需处理`;
}

/** Friendly prefix for agent tool names. */
export const TOOL_LABEL: Record<string, string> = {
  spec_propose: '需求卡',
  spec_read: '需求卡',
  model_apply: '建模',
  model_try: '试算',
  model_query: '读取模型',
  model_eval: '求值',
  params_set: '参数',
  print_check: '打印检查',
  printer_profile: '打印机档案',
  candidates: '方案',
  export: '导出',
};
export const toolName = (t: string) => TOOL_LABEL[t] ?? t;

/** Calls `fn` on Escape while `active`. */
export function useEscape(active: boolean, fn: () => void) {
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fn();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [active, fn]);
}

/** Closes a popover on outside pointer-down or Escape. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEscape(open, close);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [ref, open, close]);
}

type IconName =
  | 'logo' | 'back' | 'undo' | 'down' | 'clock' | 'weight' | 'lock' | 'unlock' | 'send' | 'stop' | 'more' | 'save' | 'share'
  | 'close' | 'copy' | 'panel' | 'check' | 'x' | 'target' | 'spark' | 'compare' | 'refresh' | 'eye' | 'plus' | 'chev';

const PATHS: Record<IconName, ReactNode> = {
  logo: <><path d="M12 2 21 7v10l-9 5-9-5V7z" /><path d="M3 7l9 5 9-5M12 12v10" /></>,
  back: <path d="m15 18-6-6 6-6" />,
  undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></>,
  down: <path d="m6 9 6 6 6-6" />,
  chev: <path d="m9 18 6-6-6-6" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  weight: <><path d="M5 20h14l-2-11H7z" /><path d="M9 9a3 3 0 0 1 6 0" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  unlock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" />,
  more: <><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></>,
  save: <><path d="M5 3h11l3 3v15H5z" /><path d="M8 3v5h8V3M8 21v-7h8v7" /></>,
  share: <><circle cx="18" cy="5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="m8.2 10.8 7.6-4.4M8.2 13.2l7.6 4.4" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  x: <path d="M7 7l10 10M17 7 7 17" />,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>,
  check: <path d="m5 12 5 5 9-10" />,
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>,
  spark: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />,
  compare: <><rect x="3" y="5" width="7" height="14" rx="1.5" /><rect x="14" y="5" width="7" height="14" rx="1.5" /></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
};

export function Icon({ name, size = 14, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {PATHS[name]}
    </svg>
  );
}

/** Triggers a browser download for a URL. */
export function downloadUrl(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
