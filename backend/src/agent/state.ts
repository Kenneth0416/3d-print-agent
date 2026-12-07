import type { ChatMessage, ChatTool, RevisionSource } from "../types.js";

/** Tools whose result `details` carry a committed model revision. */
export const COMMIT_TOOLS = new Set(["model_apply", "params_set"]);
export const REV_ENTRY = "forma-rev";
export const STATE_MESSAGE = "forma-state";
export const CANDIDATES_ENTRY = "forma-candidates";

export type RevDetails = {
  rev: number;
  parent: number | null;
  script: string;
  overrides: Record<string, number>;
  source?: RevisionSource;
};

// Minimal structural view of pi session entries; avoids depending on internal types.
export type EntryLike = {
  type: string;
  id: string;
  parentId?: string | null;
  timestamp?: string;
  customType?: string;
  data?: unknown;
  message?: {
    role: string;
    content?: unknown;
    toolName?: string;
    toolCallId?: string;
    details?: unknown;
    isError?: boolean;
    timestamp?: number;
    customType?: string;
  };
};

/** The model revision an entry commits, if any. */
export function revOfEntry(e: EntryLike): RevDetails | undefined {
  if (e.type === "custom" && e.customType === REV_ENTRY) return e.data as RevDetails;
  if (e.type === "message" && e.message?.role === "toolResult" && !e.message.isError) {
    const d = e.message.details as Partial<RevDetails> | undefined;
    if (e.message.toolName && COMMIT_TOOLS.has(e.message.toolName) && d && typeof d.rev === "number") return d as RevDetails;
  }
  return undefined;
}

/** Last committed revision on a branch (root..leaf). Rev 0 when nothing was committed yet. */
export function headOf(branch: EntryLike[]): { details: RevDetails; entryId: string | null } {
  for (let i = branch.length - 1; i >= 0; i--) {
    const d = revOfEntry(branch[i]);
    if (d) return { details: d, entryId: branch[i].id };
  }
  return { details: { rev: 0, parent: null, script: "", overrides: {} }, entryId: null };
}

/** The revision the model last saw on this branch: its own commits or the last state message. */
export function agentSeenRev(branch: EntryLike[]): number | undefined {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === "message" && e.message?.role === "toolResult") {
      const d = revOfEntry(e);
      if (d) return d.rev;
    }
    if (e.type === "custom_message" && e.customType === STATE_MESSAGE) {
      const rev = (e as { details?: { rev?: number } }).details?.rev;
      if (typeof rev === "number") return rev;
    }
    if (e.type === "message" && e.message?.role === "custom" && e.message.customType === STATE_MESSAGE) {
      const rev = (e.message.details as { rev?: number } | undefined)?.rev;
      if (typeof rev === "number") return rev;
    }
  }
  return undefined;
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c): c is { type: "text"; text: string } => !!c && (c as { type?: string }).type === "text")
    .map((c) => c.text)
    .join("");
}

export function toolCallsOf(content: unknown): { id: string; name: string; arguments: Record<string, unknown> }[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((c) => c && (c as { type?: string }).type === "toolCall")
    .map((c) => c as { id: string; name: string; arguments: Record<string, unknown> });
}

/** Human label for the step log. */
export function toolLabel(tool: string, args: Record<string, unknown> | undefined): string {
  const a = args ?? {};
  switch (tool) {
    case "model_apply":
      return a.revert_to !== undefined ? `回退到 r${a.revert_to}` : `修改模型：${String(a.note ?? "").slice(0, 60)}`;
    case "params_set":
      return `调整参数：${Object.entries((a.values as Record<string, number>) ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")
        .slice(0, 80)}`;
    case "model_query":
      return `查询 ${a.what ?? ""}${a.part ? ` ${a.part}` : ""}`;
    case "model_view":
      return `渲染 ${a.view ?? "iso"} 视图${a.overlay ? "（DFM 叠加）" : ""}`;
    case "print_check":
      return `打印检查${a.printer ? `（${a.printer}）` : ""}`;
    case "model_try":
      return `试算 ${Array.isArray(a.variants) ? a.variants.length : 0} 个变体（不提交）`;
    case "spec_propose":
      return `提议修改需求卡：${String(a.reason ?? "").slice(0, 60)}`;
    default:
      return tool;
  }
}

export function summarize(text: string, max = 200): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Rebuild the chat transcript of a branch for GET /messages. */
export function transcript(branch: EntryLike[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const toolsById = new Map<string, ChatTool>();
  for (const e of branch) {
    if (e.type !== "message" || !e.message) continue;
    const m = e.message;
    const created_at = e.timestamp ?? new Date(m.timestamp ?? Date.now()).toISOString();
    if (m.role === "user") {
      out.push({ id: e.id, role: "user", text: textOf(m.content), created_at });
    } else if (m.role === "assistant") {
      const tools = toolCallsOf(m.content).map((tc) => {
        const t: ChatTool = { call_id: tc.id, tool: tc.name, label: toolLabel(tc.name, tc.arguments), ok: true, summary: "" };
        toolsById.set(tc.id, t);
        return t;
      });
      const text = textOf(m.content);
      if (!text && !tools.length) continue;
      out.push({ id: e.id, role: "assistant", text, created_at, tools: tools.length ? tools : undefined });
    } else if (m.role === "toolResult" && m.toolCallId) {
      const t = toolsById.get(m.toolCallId);
      if (t) {
        t.ok = !m.isError;
        t.summary = summarize(textOf(m.content));
        const d = revOfEntry(e);
        if (d) t.rev = d.rev;
      }
    }
  }
  return out;
}
