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
import type {
  AdminReport,
  Comment,
  CommunityWorkDetail,
  FileKind,
  GalleryItem,
  LoginResponse,
  Me,
  ModerationAction,
  Page,
  PlatformFile,
  ReportReason,
  ReportStatus,
  ReportTargetType,
  Session,
  UserProfile,
  Version,
  VersionMeta,
  Visibility,
  Work,
  WorkDetail,
} from './platformTypes';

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
  /** Commits an external script (e.g. a restored platform version) as the new head. */
  load(id: string, input: { script: string; overrides?: Record<string, number>; spec?: Spec; note?: string }): Promise<Revision>;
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

/** Platform API — docs/platform-api.md, served by platform/. Paths live in httpPlatform's PLATFORM_PATHS. */
export interface PlatformApi {
  readonly mode: 'mock' | 'http';

  // /api/auth
  register(input: { email: string; password: string; handle: string; displayName?: string }): Promise<LoginResponse>;
  /** `email` may also be a handle. */
  login(input: { email: string; password: string }): Promise<LoginResponse>;
  /** Exchanges the `forma_rt` cookie for an access token; null when there is no session. */
  refresh(): Promise<LoginResponse | null>;
  logout(): Promise<void>;
  verifyEmail(token: string): Promise<void>;
  resendVerification(): Promise<void>;
  forgotPassword(email: string): Promise<void>;
  resetPassword(token: string, password: string): Promise<void>;
  oauthProviders(): Promise<string[]>;
  /** Full-page URL that starts the OAuth flow and comes back to `redirect` (a same-site path). */
  oauthStartUrl(provider: string, redirect: string): string;

  // /api/me
  me(): Promise<Me>;
  updateMe(patch: { displayName?: string; bio?: string; handle?: string }): Promise<Me>;
  changeEmail(input: { email: string; password: string }): Promise<Me>;
  changePassword(input: { currentPassword?: string; newPassword: string }): Promise<void>;
  uploadAvatar(file: Blob): Promise<Me>;
  deleteAvatar(): Promise<Me>;
  sessions(): Promise<Session[]>;
  revokeSession(id: string): Promise<void>;
  myFavorites(cursor?: string): Promise<Page<GalleryItem>>;
  myLikes(cursor?: string): Promise<Page<GalleryItem>>;
  deleteAccount(input: { confirmHandle: string; password?: string }): Promise<void>;

  // /api/users
  user(handle: string): Promise<UserProfile>;
  userWorks(handle: string, cursor?: string): Promise<Page<GalleryItem>>;

  // /api/works
  listWorks(input?: { q?: string; sort?: WorkSort; visibility?: Visibility; trash?: boolean; cursor?: string }): Promise<Page<Work>>;
  createWork(input: { title?: string; description?: string; tags?: string[]; license?: string; allowRemix?: boolean; script?: string; params?: Record<string, unknown>; spec?: Record<string, unknown>; message?: string; agentSessionId?: string }): Promise<WorkDetail>;
  getWork(id: string): Promise<WorkDetail>;
  updateWork(id: string, patch: { title?: string; description?: string; tags?: string[]; license?: string; allowRemix?: boolean }): Promise<WorkDetail>;
  /** Moves the work to the recycle bin. */
  trashWork(id: string): Promise<void>;
  deleteWorkPermanently(id: string): Promise<void>;
  restoreWork(id: string): Promise<WorkDetail>;
  duplicateWork(id: string, title?: string): Promise<WorkDetail>;
  listVersions(id: string): Promise<VersionMeta[]>;
  getVersion(id: string, versionId: string): Promise<Version>;
  createVersion(id: string, input: { script: string; params?: Record<string, unknown>; spec?: Record<string, unknown>; message?: string; agentSessionId?: string; parentVersionId?: string }): Promise<Version>;
  restoreVersion(id: string, versionId: string): Promise<Version>;
  uploadVersionFile(id: string, versionId: string, kind: FileKind, file: Blob, filename: string): Promise<PlatformFile>;
  /** Downloads the `*.forma.json` bundle. */
  exportWork(id: string, versionId?: string): Promise<{ blob: Blob; filename: string }>;
  importWork(bundle: unknown): Promise<WorkDetail>;
  publishWork(id: string, input: PublishInput): Promise<WorkDetail>;
  unpublishWork(id: string): Promise<WorkDetail>;

  // /api/community
  listCommunity(input: { sort: CommunitySort; q?: string; tag?: string; cursor?: string }): Promise<Page<GalleryItem>>;
  communityTags(): Promise<Array<{ tag: string; count: number }>>;
  getCommunityWork(id: string): Promise<CommunityWorkDetail>;
  listRemixes(id: string, cursor?: string): Promise<Page<GalleryItem>>;
  like(id: string, on: boolean): Promise<{ liked: boolean; count: number }>;
  favorite(id: string, on: boolean): Promise<{ favorited: boolean; count: number }>;
  listComments(id: string, cursor?: string): Promise<Page<Comment>>;
  addComment(id: string, body: string, parentId?: string): Promise<Comment>;
  editComment(commentId: string, body: string): Promise<Comment>;
  deleteComment(commentId: string): Promise<void>;
  /** Copies the published version into a new private work of mine. */
  remix(id: string, title?: string): Promise<Work & { canEdit?: boolean }>;
  report(input: { targetType: ReportTargetType; targetId: string; reason: ReportReason; details?: string }): Promise<{ id: string }>;

  // /api/admin (moderator / admin)
  adminReports(input: { status: ReportStatus; cursor?: string }): Promise<Page<AdminReport>>;
  resolveReport(id: string, input: { status: Exclude<ReportStatus, 'open'>; action?: ModerationAction; note?: string }): Promise<void>;
}

export type WorkSort = 'updated' | 'created' | 'title';
export type CommunitySort = 'popular' | 'new' | 'top';
export interface PublishInput {
  visibility?: Exclude<Visibility, 'private'>;
  versionId?: string;
  title?: string;
  description?: string;
  tags?: string[];
  license?: string;
  allowRemix?: boolean;
}
