// Account / works / community types. Mirrors docs/platform-api.md (owned by the platform/ thread).

export interface User {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
  bio?: string;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  handle: string;
  displayName: string;
  avatarUrl?: string;
}

export type Visibility = 'private' | 'unlisted' | 'public';

export interface Work {
  id: string;
  title: string;
  description: string;
  tags: string[];
  thumbUrl?: string;
  visibility: Visibility;
  ownerId: string;
  /** Workbench project backing this work. */
  projectId?: string;
  versionCount: number;
  printer?: string;
  material?: string;
  stats?: { grams: number; printMinutes: number };
  remixOf?: { id: string; title: string; owner: PublicUser };
  createdAt: string;
  updatedAt: string;
}

export interface CommunityWork extends Work {
  owner: PublicUser;
  likes: number;
  favorites: number;
  comments: number;
  remixes: number;
  likedByMe: boolean;
  favoritedByMe: boolean;
  publishedAt: string;
  /** Parameters exposed as a template (“只填几个数”). */
  params?: Array<{ name: string; label: string; value: number; min: number; max: number; step: number; unit?: string }>;
}

export interface Comment {
  id: string;
  author: PublicUser;
  body: string;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface AuthResult {
  accessToken: string;
  user: User;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface WorkVersion {
  id: string;
  workId: string;
  message: string;
  script: string;
  params: unknown;
  spec: unknown;
  agentSessionId?: string | number;
  thumbUrl?: string;
  createdAt: string;
}
