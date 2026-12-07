import type {
  AgentEvent,
  Branch,
  ChatMessage,
  CheckReport,
  ExportFormat,
  FeedbackInput,
  FeedbackResult,
  MaterialInfo,
  PrinterInfo,
  Project,
  Revision,
  RevisionSummary,
  Selection,
  Spec,
  SpecProposal,
} from './types';
import type { AuthResult, Comment, CommunityWork, Page, User, Visibility, Work, WorkVersion } from './platformTypes';

/** Workbench API — docs/api.md, served by backend/ under /api/agent. */
export interface WorkbenchApi {
  readonly mode: 'mock' | 'http';
  health(): Promise<{ ok: boolean; worker: boolean; model: string }>;
  printers(): Promise<{ printers: PrinterInfo[]; materials: MaterialInfo[] }>;
  createProject(input: { work_id: string; title?: string; printer?: string; material?: string; spec?: Spec; script?: string }): Promise<Project>;
  getProject(id: string): Promise<Project>;
  patchProject(id: string, patch: { title?: string; printer?: string; material?: string }): Promise<Project>;
  messages(id: string): Promise<ChatMessage[]>;
  sendMessage(id: string, input: { text: string; selection?: Selection }): Promise<{ run_id: string }>;
  abort(id: string): Promise<void>;
  /** Subscribes to the project's SSE stream. Returns an unsubscribe function. */
  subscribe(id: string, onEvent: (e: AgentEvent) => void, onStatus?: (s: 'open' | 'reconnecting') => void): () => void;
  revisions(id: string): Promise<RevisionSummary[]>;
  revision(id: string, rev: number): Promise<Revision>;
  setParams(id: string, base_rev: number, values: Record<string, number>): Promise<Revision>;
  revert(id: string, rev: number): Promise<Revision>;
  check(id: string, rev?: number): Promise<CheckReport>;
  putSpec(id: string, spec: Spec): Promise<{ spec: Spec }>;
  answerProposal(id: string, pid: string, accept: boolean): Promise<{ spec: Spec; proposal: SpecProposal }>;
  candidates(id: string, count: number, brief?: string): Promise<{ group: string }>;
  chooseCandidate(id: string, rev: number): Promise<Project>;
  branches(id: string): Promise<Branch[]>;
  checkout(id: string, branchId: string): Promise<Project>;
  /** Resolves a downloadable URL for the file (mock builds a Blob URL). */
  exportFile(id: string, rev: number, format: ExportFormat): Promise<{ url: string; filename: string }>;
  feedback(id: string, input: FeedbackInput): Promise<FeedbackResult>;
  /** Fetches a GLB / PNG that needs the bearer token, as an object URL. */
  authedBlobUrl(url: string): Promise<string>;
}

/** Platform API — docs/platform-api.md, served by platform/. */
export interface PlatformApi {
  readonly mode: 'mock' | 'http';
  register(input: { email: string; password: string; handle: string }): Promise<AuthResult>;
  login(input: { email: string; password: string }): Promise<AuthResult>;
  refresh(): Promise<AuthResult | null>;
  logout(): Promise<void>;
  forgotPassword(email: string): Promise<void>;
  resetPassword(token: string, password: string): Promise<void>;
  me(): Promise<User>;
  updateMe(patch: Partial<Pick<User, 'displayName' | 'bio' | 'avatarUrl' | 'handle'>>): Promise<User>;

  listWorks(input?: { q?: string; cursor?: string }): Promise<Page<Work>>;
  getWork(id: string): Promise<Work>;
  createWork(input: { title: string; description?: string; tags?: string[] }): Promise<Work>;
  updateWork(id: string, patch: Partial<Pick<Work, 'title' | 'description' | 'tags' | 'visibility'>>): Promise<Work>;
  deleteWork(id: string): Promise<void>;
  duplicateWork(id: string): Promise<Work>;
  listVersions(workId: string): Promise<WorkVersion[]>;
  saveVersion(workId: string, input: { script: string; params: unknown; spec: unknown; message: string; agentSessionId?: string | number; thumbnail?: Blob }): Promise<WorkVersion>;
  publishWork(id: string, input: { visibility: Visibility; description?: string; tags?: string[] }): Promise<Work>;

  listCommunity(input: { sort: 'new' | 'popular'; q?: string; tag?: string; cursor?: string }): Promise<Page<CommunityWork>>;
  getCommunityWork(id: string): Promise<CommunityWork>;
  like(id: string, on: boolean): Promise<{ likes: number; likedByMe: boolean }>;
  favorite(id: string, on: boolean): Promise<{ favorites: number; favoritedByMe: boolean }>;
  listComments(id: string, cursor?: string): Promise<Page<Comment>>;
  addComment(id: string, body: string): Promise<Comment>;
  remix(id: string): Promise<Work>;
  report(id: string, reason: string): Promise<void>;
  listFavorites(cursor?: string): Promise<Page<CommunityWork>>;
  userProfile(handle: string): Promise<{ user: import('./platformTypes').PublicUser & { bio?: string }; works: CommunityWork[] }>;
}
