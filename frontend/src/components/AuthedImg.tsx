import { useEffect, useState } from 'react';
import { workbench } from '../api';

/** <img> for backend images that need the bearer token (renders, heatmaps). */
export function AuthedImg({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    setFailed(false);
    workbench
      .authedBlobUrl(src)
      .then((u) => {
        if (u.startsWith('blob:') && u !== src) made = u;
        if (live) setUrl(u);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [src]);
  if (failed) return <span className="muted">图片加载失败</span>;
  if (!url) return <span className="spinner" aria-label="加载中" />;
  return <img src={url} alt={alt} className={className} loading="lazy" />;
}
