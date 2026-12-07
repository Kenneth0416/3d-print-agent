// Account / works / community types. Mirrors docs/platform-api.md (served by platform/).

export type Role = 'user' | 'moderator' | 'admin';

/** `UserPublic` in the contract. */
export interface UserPublic {
  id: string;
  handle: string;
  displayName: string;
  bio?: string | null;
  avatarUrl?: string | null;
}
/** Older name kept for callers outside the account pages. */
export type PublicUser = UserPublic;

/** `Me` in the contract: the signed-in user. */
export interface Me extends UserPublic {
  email: string;
  emailVerified: boolean;
  role: Role;
  hasPassword: boolean;
  createdAt: string;
}
export type User = Me;

export interface LoginResponse {
  accessToken: string;
  tokenType: 'Bearer' | string;
  expiresIn: number;
  refreshToken?: string;
  user: Me;
}
/** Older name; http.ts's refresh handler uses it. */
export type AuthResult = LoginResponse;

export interface UserProfile extends UserPublic {
  joinedAt: string;
  stats: { publishedWorks: number; likesReceived: number };
}

export interface Session {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
  current: boolean;
}

export type Visibility = 'private' | 'unlisted' | 'public';

export interface WorkStats {
  likes: number;
  favorites: number;
  comments: number;
  remixes: number;
  views: number;
}

export interface Work {
  id: string;
  title: string;
  description: string;
  tags: string[];
  visibility: Visibility;
  license: string;
  allowRemix: boolean;
  currentVersionId: string | null;
  publishedVersionId: string | null;
  publishedAt: string | null;
  remixedFrom: { workId: string; versionId: string | null } | null;
  stats: WorkStats;
  thumbnailUrl: string | null;
  hidden: boolean;
  hiddenReason: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type FileKind = 'thumbnail' | 'stl' | '3mf' | 'step' | 'glb' | 'obj' | 'gcode' | 'other';

export interface PlatformFile {
  id: string;
  kind: FileKind | string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  /** `/api/files/:id` */
  url: string;
  createdAt: string;
}

export interface VersionMeta {
  id: string;
  number: number;
  parentVersionId: string | null;
  message: string | null;
  agentSessionId: string | null;
  thumbnailUrl: string | null;
  createdAt: string;
}

export interface Version extends VersionMeta {
  script: string;
  params: Record<string, unknown>;
  spec: Record<string, unknown>;
  files: PlatformFile[];
}

export interface WorkDetail extends Work {
  canEdit: boolean;
  versionCount: number;
  currentVersion: Version | null;
}

export interface Viewer {
  liked: boolean;
  favorited: boolean;
}

export type GalleryItem = Omit<Work, 'currentVersionId' | 'hidden' | 'hiddenReason' | 'deletedAt'> & {
  author: UserPublic;
  viewer: Viewer | null;
};
/** Older name for a gallery card. */
export type CommunityWork = GalleryItem;

export interface PublishedVersion {
  id: string;
  number: number;
  script: string;
  params: Record<string, unknown>;
  spec: Record<string, unknown>;
  message: string | null;
  createdAt: string;
  files: PlatformFile[];
}

export type CommunityWorkDetail = Omit<GalleryItem, 'remixedFrom' | 'viewer'> & {
  remixedFrom: { workId: string; title: string; authorHandle: string } | null;
  publishedVersion: PublishedVersion | null;
  viewer: (Viewer & { isOwner: boolean }) | null;
};

export interface Comment {
  id: string;
  parentId: string | null;
  body: string;
  deleted: boolean;
  hidden: boolean;
  author: UserPublic | null;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
}

export type ReportTargetType = 'work' | 'comment' | 'user';
export type ReportReason = 'spam' | 'inappropriate' | 'copyright' | 'dangerous' | 'harassment' | 'other';
export type ReportStatus = 'open' | 'actioned' | 'dismissed';
export type ModerationAction = 'none' | 'hide' | 'unhide' | 'suspend_user';

/** Shape of `/api/admin/reports` items. `target` is a preview whose fields depend on targetType. */
export interface AdminReport {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: string;
  resolvedAt?: string | null;
  note?: string | null;
  reporter: UserPublic | null;
  target: {
    title?: string;
    body?: string;
    handle?: string;
    displayName?: string;
    hidden?: boolean;
    workId?: string;
    author?: UserPublic | null;
    [k: string]: unknown;
  } | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Chinese text for the error codes the platform contract lists. */
export const ERROR_MESSAGES: Record<string, string> = {
  validation_error: '提交的内容格式不正确，请检查后重试',
  unauthorized: '登录已过期，请重新登录',
  invalid_credentials: '邮箱 / 用户名或密码不正确',
  forbidden: '没有权限执行此操作',
  account_suspended: '该账号已被封禁，如有疑问请联系管理员',
  not_found: '内容不存在或已被删除',
  email_taken: '该邮箱已注册',
  handle_taken: '该用户名已被占用',
  already_reported: '你已经举报过了，我们会尽快处理',
  rate_limited: '操作太频繁，请稍后再试',
  invalid_token: '链接无效或已过期，请重新申请',
};

/** Friendly messages for `/login?oauth_error=<code>`. */
export const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: '你取消了第三方授权',
  account_suspended: ERROR_MESSAGES.account_suspended,
  email_unverified: '第三方账号的邮箱未验证，无法自动关联，请先用邮箱登录',
  email_not_verified: '第三方账号的邮箱未验证，无法自动关联，请先用邮箱登录',
  invalid_state: '登录请求已过期，请重新尝试',
  state_mismatch: '登录请求已过期，请重新尝试',
  provider_error: '第三方服务暂时不可用，请稍后再试',
  not_configured: '该登录方式暂未开启',
};

export const LICENSES: Array<{ id: string; name: string }> = [
  { id: 'CC-BY-4.0', name: 'CC BY 4.0（署名）' },
  { id: 'CC-BY-SA-4.0', name: 'CC BY-SA 4.0（署名-相同方式共享）' },
  { id: 'CC-BY-NC-4.0', name: 'CC BY-NC 4.0（署名-非商业）' },
  { id: 'CC0-1.0', name: 'CC0（放弃版权）' },
  { id: 'all-rights-reserved', name: '保留所有权利' },
];
export const licenseName = (id: string) => LICENSES.find((l) => l.id === id)?.name.replace(/（.*）$/, '') ?? id;

export const REPORT_REASONS: Array<{ id: ReportReason; label: string }> = [
  { id: 'copyright', label: '侵权 / 盗用他人设计' },
  { id: 'dangerous', label: '可能造成危险（武器、违禁品等）' },
  { id: 'spam', label: '垃圾信息或广告' },
  { id: 'inappropriate', label: '内容不当' },
  { id: 'harassment', label: '骚扰或人身攻击' },
  { id: 'other', label: '其他' },
];
