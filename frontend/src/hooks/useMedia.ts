import { useSyncExternalStore } from 'react';

function subscribeMq(q: string) {
  return (cb: () => void) => {
    const mq = window.matchMedia(q);
    mq.addEventListener('change', cb);
    return () => mq.removeEventListener('change', cb);
  };
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(subscribeMq(query), () => window.matchMedia(query).matches, () => false);
}

/** Layout breakpoints shared by every page. phone < 768 ≤ tablet < 1200 ≤ desktop. */
export type DeviceClass = 'phone' | 'tablet' | 'desktop';
export function useDevice(): DeviceClass {
  const phone = useMedia('(max-width: 767px)');
  const tablet = useMedia('(min-width: 768px) and (max-width: 1199px)');
  return phone ? 'phone' : tablet ? 'tablet' : 'desktop';
}
