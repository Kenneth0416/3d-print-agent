import type { PlatformApi, WorkbenchApi } from './client';
import { httpWorkbench } from './httpWorkbench';
import { mockWorkbench } from './mock/mockWorkbench';
import { httpPlatform } from './httpPlatform';
import { mockPlatform } from './mock/mockPlatform';
import { setRefreshHandler } from './http';

export type ApiMode = 'mock' | 'http';

/**
 * `VITE_API_MODE=http` talks to backend/ + platform/; anything else uses the in-browser mock.
 * In dev builds `?api=mock|http` or localStorage `forma.apiMode` overrides it at runtime.
 */
function resolveMode(): ApiMode {
  // Production builds use only the build-time mode: a `?api=mock` link must not be able to switch a
  // real deployment (persistently) to the offline mock with its demo auto-login.
  if (!import.meta.env.DEV) return import.meta.env.VITE_API_MODE === 'http' ? 'http' : 'mock';
  const q = new URLSearchParams(location.search).get('api');
  if (q === 'mock' || q === 'http') localStorage.setItem('forma.apiMode', q);
  const ls = localStorage.getItem('forma.apiMode');
  if (ls === 'mock' || ls === 'http') return ls;
  return import.meta.env.VITE_API_MODE === 'http' ? 'http' : 'mock';
}

export const apiMode: ApiMode = resolveMode();
export const workbench: WorkbenchApi = apiMode === 'http' ? httpWorkbench : mockWorkbench;
export const platform: PlatformApi = apiMode === 'http' ? httpPlatform : mockPlatform;

setRefreshHandler(() => platform.refresh());

export * from './types';
export * from './platformTypes';
