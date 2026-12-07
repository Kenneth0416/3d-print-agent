import { useToasts } from '../store/toast';

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'error' ? 'toast-err' : ''}`}>{t.text}</div>
      ))}
    </div>
  );
}
