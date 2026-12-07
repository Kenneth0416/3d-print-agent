// HTTP adapter for backend/ — docs/api.md. JSON passes through unchanged.
import type { WorkbenchApi } from './client';
import { getAccessToken, request } from './http';
import { AGENT_EVENT_TYPES, type AgentEvent, type ExportFormat, type Project, type Revision } from './types';

const B = '/api/agent';
const P = (id: string) => `${B}/projects/${encodeURIComponent(id)}`;

export const httpWorkbench: WorkbenchApi = {
  mode: 'http',
  health: () => request(`${B}/health`),
  printers: () => request(`${B}/printers`),
  createProject: (input) => request(`${B}/projects`, { body: input }),
  getProject: (id) => request(P(id)),
  patchProject: (id, patch) => request(P(id), { method: 'PATCH', body: patch }),
  messages: (id) => request(`${P(id)}/messages`),
  sendMessage: (id, input) => request(`${P(id)}/messages`, { body: input }),
  abort: async (id) => {
    await request(`${P(id)}/abort`, { method: 'POST', body: {} });
  },
  revisions: (id) => request(`${P(id)}/revisions`),
  revision: (id, rev) => request(`${P(id)}/revisions/${rev}`),
  setParams: (id, base_rev, values) => request<Revision>(`${P(id)}/params`, { body: { base_rev, values } }),
  load: (id, input) => request<Revision>(`${P(id)}/load`, { body: input }),
  revert: (id, rev) => request(`${P(id)}/revert`, { body: { rev } }),
  check: (id, rev) => request(`${P(id)}/check`, { body: rev === undefined ? {} : { rev } }),
  putSpec: (id, spec) => request(`${P(id)}/spec`, { method: 'PUT', body: spec }),
  answerProposal: (id, pid, accept) => request(`${P(id)}/spec/proposals/${encodeURIComponent(pid)}`, { body: { accept } }),
  candidates: (id, count, brief) => request(`${P(id)}/candidates`, { body: { count, brief } }),
  chooseCandidate: (id, rev) => request<Project>(`${P(id)}/candidates/${rev}/choose`, { method: 'POST', body: {} }),
  branches: (id) => request(`${P(id)}/branches`),
  checkout: (id, branchId) => request(`${P(id)}/branches/${encodeURIComponent(branchId)}/checkout`, { method: 'POST', body: {} }),
  async exportFile(id, rev, format: ExportFormat) {
    const res = await request<Response>(`${P(id)}/export`, { query: { rev, format }, raw: true });
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') ?? '';
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd)?.[1];
    return { url: URL.createObjectURL(blob), filename: name ? decodeURIComponent(name) : `forma-v${rev}.${format}` };
  },
  feedback: (id, input) => request(`${P(id)}/feedback`, { body: input }),
  async authedBlobUrl(url) {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return url;
    const res = await request<Response>(url, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  subscribe(id, onEvent, onStatus) {
    let es: EventSource | null = null;
    let closed = false;
    let retry = 1000;
    const open = () => {
      const t = getAccessToken();
      es = new EventSource(`${P(id)}/events${t ? `?access_token=${encodeURIComponent(t)}` : ''}`);
      es.onopen = () => {
        retry = 1000;
        onStatus?.('open');
      };
      for (const type of AGENT_EVENT_TYPES) {
        es.addEventListener(type, (ev) => {
          try {
            const data = JSON.parse((ev as MessageEvent).data || '{}');
            onEvent({ type, ...data } as AgentEvent);
          } catch {
            /* ignore malformed */
          }
        });
      }
      es.onerror = () => {
        es?.close();
        if (closed) return;
        onStatus?.('reconnecting');
        // Reconnect with a fresh token; the server re-sends `hello` with the full project.
        setTimeout(() => !closed && open(), retry);
        retry = Math.min(retry * 2, 15000);
      };
    };
    open();
    return () => {
      closed = true;
      es?.close();
    };
  },
};
