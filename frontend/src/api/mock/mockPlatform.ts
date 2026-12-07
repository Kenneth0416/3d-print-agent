// In-browser stand-in for platform/ (docs/platform-api.md): accounts, works (versions, trash,
// export/import, publish), community (likes, favorites, threaded comments, remix, reports) and the
// moderator queue. Persisted in localStorage so reloads keep the session and everything the user did.
import type { CommunitySort, PlatformApi, PublishInput, WorkSort } from '../client';
import {
  ApiError,
  ERROR_MESSAGES,
  type AdminReport,
  type Comment,
  type CommunityWorkDetail,
  type FileKind,
  type GalleryItem,
  type LoginResponse,
  type Me,
  type ModerationAction,
  type Page,
  type PlatformFile,
  type ReportReason,
  type ReportStatus,
  type ReportTargetType,
  type Role,
  type Session,
  type UserProfile,
  type UserPublic,
  type Version,
  type VersionMeta,
  type Visibility,
  type Work,
  type WorkDetail,
} from '../platformTypes';

const STORE_KEY = 'forma.mockPlatform.v2';
/** Where the mock leaves the last password-reset / email-verification token (the pages show it as a link). */
export const MOCK_RESET_KEY = 'forma.mock.lastResetToken';
export const MOCK_VERIFY_KEY = 'forma.mock.lastVerifyToken';

interface StoredUser {
  id: string;
  handle: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  email: string;
  emailVerified: boolean;
  role: Role;
  password: string | null;
  suspended: boolean;
  createdAt: string;
}

interface StoredVersion {
  id: string;
  workId: string;
  number: number;
  parentVersionId: string | null;
  message: string | null;
  agentSessionId: string | null;
  /** `iso:<shape>:<hue>` (generated on read) or a data URL. */
  thumb: string | null;
  script: string;
  params: Record<string, unknown>;
  spec: Record<string, unknown>;
  createdAt: string;
}

interface StoredFile extends PlatformFile {
  workId: string;
  versionId: string;
}

interface StoredWork {
  id: string;
  ownerId: string;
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
  hidden: boolean;
  hiddenReason: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  likedBy: string[];
  favoritedBy: string[];
  /** Counts from people that don't exist in the mock (seed realism). */
  baseLikes: number;
  baseFavorites: number;
  remixes: number;
  views: number;
}

interface StoredComment {
  id: string;
  workId: string;
  parentId: string | null;
  authorId: string;
  body: string;
  deleted: boolean;
  hidden: boolean;
  createdAt: string;
  editedAt: string | null;
}

interface StoredReport {
  id: string;
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  createdAt: string;
  resolvedAt: string | null;
  note: string | null;
}

interface StoredSession {
  id: string;
  userId: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
}

interface Db {
  users: StoredUser[];
  works: StoredWork[];
  versions: StoredVersion[];
  files: StoredFile[];
  comments: StoredComment[];
  reports: StoredReport[];
  sessions: StoredSession[];
  resetTokens: Record<string, string>;
  verifyTokens: Record<string, string>;
  /** This browser's session id. */
  sid: string | null;
}

// ---------------------------------------------------------------------------
// helpers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const latency = () => sleep(150 + Math.random() * 150);
const rid = (p: string) => `${p}${Math.random().toString(36).slice(2, 10)}`;
const now = () => new Date().toISOString();
const daysAgo = (d: number, h = 0) => new Date(Date.now() - d * 86400000 - h * 3600000).toISOString();
const clone = <T>(v: T): T => structuredClone(v);
const HANDLE_RE = /^[a-z0-9_-]{3,30}$/;
const EMAIL_RE = /^\S+@\S+\.\S+$/;

const err = (status: number, code: string, message = ERROR_MESSAGES[code] ?? code) => new ApiError(status, code, message);
const notFound = () => err(404, 'not_found');
const unauthorized = () => err(401, 'unauthorized', '请先登录');
const invalid = (message: string, path = '') => new ApiError(400, 'validation_error', message, [{ path, message }]);

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------------
// isometric thumbnails: each seed part is a handful of boxes rendered as an SVG data URL

type Box = [x: number, y: number, z: number, w: number, d: number, h: number];

function isoThumb(boxes: Box[], hue: number): string {
  const c = Math.cos(Math.PI / 6);
  const s = 0.5;
  const P = (x: number, y: number, z: number) => [(x - y) * c, (x + y) * s - z] as const;
  const polys: string[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const poly = (pts: ReadonlyArray<readonly [number, number, number]>, fill: string) => {
    const q = pts.map(([x, y, z]) => P(x, y, z));
    for (const [X, Y] of q) {
      minX = Math.min(minX, X); maxX = Math.max(maxX, X);
      minY = Math.min(minY, Y); maxY = Math.max(maxY, Y);
    }
    polys.push(`<polygon points="${q.map(([X, Y]) => `${X.toFixed(1)},${Y.toFixed(1)}`).join(' ')}" fill="${fill}" stroke="hsl(${hue} 35% 30%)" stroke-width="0.6" stroke-linejoin="round"/>`);
  };
  const sorted = [...boxes].sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  for (const [x, y, z, w, d, h] of sorted) {
    const X = x + w, Y = y + d, Z = z + h;
    poly([[X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]], `hsl(${hue} 45% 52%)`);
    poly([[x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z]], `hsl(${hue} 50% 62%)`);
    poly([[x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]], `hsl(${hue} 60% 80%)`);
  }
  const w = maxX - minX, h = maxY - minY;
  const pad = Math.max(w, h) * 0.22;
  // 4:3 frame around the part
  let vw = w + pad * 2, vh = h + pad * 2;
  if (vw / vh < 4 / 3) vw = (vh * 4) / 3; else vh = (vw * 3) / 4;
  const vx = minX - (vw - w) / 2, vy = minY - (vh - h) / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}">` +
    `<rect x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" fill="hsl(${hue} 30% 96%)"/>` +
    polys.join('') +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SHAPES: Record<string, Box[]> = {
  bracket: [[0, 0, 0, 60, 20, 4], [0, 0, 4, 4, 20, 50], [4, 8, 4, 36, 4, 30]],
  box: [[0, 0, 0, 60, 40, 3], [0, 0, 3, 60, 3, 28], [0, 3, 3, 3, 37, 28], [57, 3, 3, 3, 37, 28], [3, 37, 3, 54, 3, 28], [29, 3, 3, 2, 34, 22]],
  clip: [[0, 0, 0, 12, 30, 40], [12, 0, 32, 20, 30, 8], [28, 0, 16, 4, 30, 16], [12, 0, 0, 24, 30, 6]],
  cable: [[0, 0, 0, 70, 14, 4], [4, 0, 4, 6, 14, 14], [22, 0, 4, 6, 14, 14], [40, 0, 4, 6, 14, 14], [58, 0, 4, 6, 14, 14]],
  case: [[0, 0, 0, 70, 46, 20], [4, 4, 20, 62, 38, 3], [10, -1, 6, 14, 1, 6], [52, -1, 6, 8, 1, 6]],
  hook: [[0, 0, 0, 6, 20, 60], [6, 0, 0, 24, 20, 6], [24, 0, 6, 6, 20, 14], [-8, 0, 40, 8, 20, 20]],
  knob: [[0, 0, 0, 40, 40, 10], [8, 8, 10, 24, 24, 8], [16, 16, 18, 8, 8, 10]],
  stand: [[0, 0, 0, 70, 50, 4], [0, 34, 4, 70, 6, 46], [0, 0, 4, 70, 8, 8], [30, 8, 4, 10, 26, 20]],
  hinge: [[0, 0, 0, 30, 40, 4], [30, 0, 0, 30, 40, 4], [26, 0, 4, 8, 8, 6], [26, 16, 4, 8, 8, 6], [26, 32, 4, 8, 8, 6]],
  spool: [[0, 0, 0, 50, 50, 4], [15, 15, 4, 20, 20, 36], [0, 0, 40, 50, 50, 4]],
};

const thumbCache = new Map<string, string>();
function resolveThumb(t: string | null): string | null {
  if (!t || !t.startsWith('iso:')) return t;
  let url = thumbCache.get(t);
  if (!url) {
    const [, shape, hue] = t.split(':');
    url = isoThumb(SHAPES[shape] ?? SHAPES.box, Number(hue) || 0);
    thumbCache.set(t, url);
  }
  return url;
}

// ---------------------------------------------------------------------------
// seed data

const DEMO_ID = 'u_demo';
const DEMO_SCRIPT = `# forma 参数化脚本（演示数据）\nimport cadquery as cq\n\nresult = cq.Workplane("XY").box(L, W, T)\n`;

function seedUsers(): StoredUser[] {
  const u = (id: string, handle: string, displayName: string, bio: string, d: number, role: Role = 'user'): StoredUser => ({
    id, handle, displayName, bio, avatarUrl: null, email: `${handle}@forma.dev`, emailVerified: true, role,
    password: 'forma1234', suspended: false, createdAt: daysAgo(d),
  });
  return [
    // The demo account is a moderator so the 举报处理 screen can be tried offline.
    u(DEMO_ID, 'demo', '演示用户', '在家用 Bambu A1 打印各种生活小零件。', 120, 'moderator'),
    u('u_lin', 'linmaker', '林工', '机械工程师，业余做桌面收纳和工作室夹具。', 400),
    u('u_xia', 'xiaoxia3d', '小夏', 'PETG 爱好者 / 喜欢可参数化的设计', 300),
    u('u_chen', 'chen_print', '陈师傅', '维修店老板，专做各种替换零件。', 520),
    u('u_mo', 'momo', '默默', '桌搭 & 线缆整理强迫症', 210),
  ];
}

interface SeedWork {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  tags: string[];
  shape: string;
  hue: number;
  visibility?: Visibility;
  versions?: number;
  params?: Record<string, number>;
  printer?: string;
  material?: string;
  grams?: number;
  minutes?: number;
  created: number;
  published?: number;
  likes?: number;
  favs?: number;
  remixes?: number;
  license?: string;
  allowRemix?: boolean;
}

const SEED: SeedWork[] = [
  // --- the demo user's own works ---
  {
    id: 'demo-bracket', ownerId: DEMO_ID, title: '搁板 L 形支架', description: '承重 5 kg 的搁板支架，两颗 M4 螺丝固定，带加强筋。',
    tags: ['支架', '家居'], shape: 'bracket', hue: 210, versions: 4, params: { L: 80, H: 60, W: 20, T: 4 }, grams: 38, minutes: 106,
    created: 6, published: 5, likes: 42, favs: 17, remixes: 3,
  },
  {
    id: 'w_demo_box', ownerId: DEMO_ID, title: '抽屉分隔收纳盒', description: '适配宜家 ALEX 抽屉的两格收纳盒。', tags: ['收纳盒'],
    shape: 'box', hue: 150, visibility: 'private', versions: 2, params: { cols: 2, rows: 1, h: 40 }, grams: 64, minutes: 188, created: 12,
  },
  {
    id: 'w_demo_hook', ownerId: DEMO_ID, title: '门后挂钩', description: '卡在门板上的免打孔挂钩，门厚 38–42 mm。', tags: ['挂钩', '家居'],
    shape: 'hook', hue: 30, visibility: 'unlisted', versions: 1, params: { door: 40 }, grams: 21, minutes: 54, created: 20, published: 9,
    license: 'CC-BY-NC-4.0',
  },
  // --- community ---
  {
    id: 'c_cable_clip', ownerId: 'u_mo', title: '桌底线缆整理槽',
    description: '贴在桌板下面的走线槽，开口朝下方便塞线，3M 双面胶或 M3 螺丝固定都行。分段打印再拼接，适配任何长度的桌子。',
    tags: ['线缆整理', '桌搭'], shape: 'cable', hue: 190, params: { len: 180, gap: 12, depth: 18 }, material: 'petg', grams: 46, minutes: 132,
    created: 3, published: 1.2, likes: 318, favs: 141, remixes: 27,
  },
  {
    id: 'c_drawer_box', ownerId: 'u_lin', title: '可堆叠螺丝收纳盒', description: '底部带定位凸台，可以无限堆叠。每格 30×40，放 M2–M5 螺丝刚好。',
    tags: ['收纳盒', '工作室'], shape: 'box', hue: 95, params: { cols: 3, rows: 2, h: 28 }, grams: 88, minutes: 241, created: 4, published: 2,
    likes: 512, favs: 268, remixes: 61,
  },
  {
    id: 'c_pipe_clamp', ownerId: 'u_chen', title: '20 mm 水管卡扣', description: '阳台晾衣杆和水管用的 U 形卡扣，单孔 M4 沉头。PETG 打印，户外半年无变形。',
    tags: ['夹具', '替换零件'], shape: 'clip', hue: 20, params: { d: 20 }, material: 'petg', grams: 9, minutes: 22, created: 5, published: 3,
    likes: 127, favs: 48, remixes: 9,
  },
  {
    id: 'c_pi_case', ownerId: 'u_xia', title: '树莓派 5 散热外壳', description: '顶部格栅散热，侧面开 USB-C 和 HDMI 孔，卡扣合盖无需螺丝。主动散热风扇位预留。',
    tags: ['外壳', '电子'], shape: 'case', hue: 260, material: 'petg', printer: 'bambu-x1c', grams: 72, minutes: 215, created: 9, published: 4,
    likes: 689, favs: 402, remixes: 44, license: 'CC-BY-SA-4.0',
  },
  {
    id: 'c_knob', ownerId: 'u_chen', title: '燃气灶旋钮替换件', description: '原厂旋钮裂了买不到，量了一下 D 形轴 6 mm 自己画了一个。耐温建议用 ASA。',
    tags: ['替换零件', '厨房'], shape: 'knob', hue: 0, params: { shaft: 6, dia: 38 }, material: 'asa', printer: 'prusa-mk4s', grams: 12, minutes: 38,
    created: 8, published: 6, likes: 203, favs: 91, remixes: 15,
  },
  {
    id: 'c_phone_stand', ownerId: 'u_xia', title: '可调角度手机支架', description: '三档角度，底部留了充电线孔。一体打印无需支撑。',
    tags: ['支架', '桌搭'], shape: 'stand', hue: 330, params: { angle: 65, slot: 12 }, grams: 54, minutes: 149, created: 12, published: 8,
    likes: 431, favs: 175, remixes: 38,
  },
  {
    id: 'c_bench_clamp', ownerId: 'u_lin', title: '台钳软口垫', description: '磁吸式台钳软口，夹木件和铝型材不留痕。TPU 打印，内嵌 10×3 磁铁。',
    tags: ['夹具', '工作室'], shape: 'clip', hue: 120, material: 'tpu', grams: 31, minutes: 97, created: 14, published: 10,
    likes: 96, favs: 52, remixes: 4, license: 'all-rights-reserved', allowRemix: false,
  },
  {
    id: 'c_hinge', ownerId: 'u_chen', title: '柜门合页替换件', description: '老式柜门塑料合页，一体打印活动铰链（print-in-place），间隙 0.3 mm。',
    tags: ['替换零件', '家居'], shape: 'hinge', hue: 45, params: { gap: 0.3 }, material: 'petg', grams: 15, minutes: 46, created: 15, published: 13,
    likes: 158, favs: 66, remixes: 12,
  },
  {
    id: 'c_headset_hook', ownerId: 'u_mo', title: '桌边耳机挂钩', description: '夹在桌边的耳机挂钩，桌板厚度 15–30 mm 可调，带硅胶垫槽。',
    tags: ['支架', '桌搭'], shape: 'hook', hue: 280, params: { desk: 25 }, grams: 34, minutes: 90, created: 18, published: 16,
    likes: 274, favs: 99, remixes: 21,
  },
  {
    id: 'c_spool', ownerId: 'u_lin', title: '耗材线轴适配器', description: '把 1 kg 纸线轴适配到标准 AMS 料架，防止纸屑掉落。',
    tags: ['3D 打印机', '替换零件'], shape: 'spool', hue: 170, material: 'petg', printer: 'bambu-x1c', grams: 40, minutes: 112, created: 25, published: 21,
    likes: 365, favs: 188, remixes: 17, license: 'CC0-1.0',
  },
  {
    id: 'c_cable_comb', ownerId: 'u_mo', title: '网线理线梳', description: '机柜里理网线用的梳子，24 根 Cat6 一排。', tags: ['线缆整理'],
    shape: 'cable', hue: 60, params: { n: 24, d: 6.2 }, grams: 7, minutes: 18, created: 28, published: 27, likes: 64, favs: 30, remixes: 2,
  },
];

const VERSION_NOTES = ['初版：按需求卡生成', '加厚底板，增加加强筋', '螺丝孔改为沉头', '圆角 R2，减少应力集中'];

function freshDb(): Db {
  const users = seedUsers();
  const works: StoredWork[] = [];
  const versions: StoredVersion[] = [];
  for (const s of SEED) {
    const n = s.versions ?? 2;
    const created = daysAgo(s.created);
    let prev: string | null = null;
    for (let i = 1; i <= n; i++) {
      const id = `v_${s.id}_${i}`;
      versions.push({
        id, workId: s.id, number: i, parentVersionId: prev, message: VERSION_NOTES[(i - 1) % VERSION_NOTES.length], agentSessionId: s.id,
        thumb: `iso:${s.shape}:${s.hue}`, script: DEMO_SCRIPT, params: { ...(s.params ?? {}) },
        spec: { purpose: s.description, printer: s.printer ?? 'bambu-a1', material: s.material ?? 'pla', stats: s.grams ? { grams: s.grams, printMinutes: s.minutes } : undefined },
        createdAt: daysAgo(s.created - (i - 1) * Math.min(1, s.created / (n + 1))),
      });
      prev = id;
    }
    const vis = s.visibility ?? 'public';
    works.push({
      id: s.id, ownerId: s.ownerId, title: s.title, description: s.description, tags: s.tags, visibility: vis,
      license: s.license ?? 'CC-BY-4.0', allowRemix: s.allowRemix ?? true, currentVersionId: prev,
      publishedVersionId: vis === 'private' ? null : prev, publishedAt: s.published !== undefined ? daysAgo(s.published) : null,
      remixedFrom: null, hidden: false, hiddenReason: null, deletedAt: null, createdAt: created,
      updatedAt: s.id === 'demo-bracket' ? daysAgo(0, 3) : daysAgo(Math.max(0, (s.published ?? s.created) - 1)),
      likedBy: [], favoritedBy: [], baseLikes: s.likes ?? 0, baseFavorites: s.favs ?? 0, remixes: s.remixes ?? 0,
      views: (s.likes ?? 3) * 9 + 17,
    });
  }
  // The demo user favourited/liked a couple of works so 收藏 isn't empty.
  for (const id of ['c_pi_case', 'c_drawer_box']) {
    const x = works.find((v) => v.id === id)!;
    x.likedBy.push(DEMO_ID);
    x.favoritedBy.push(DEMO_ID);
  }
  works.find((x) => x.id === 'c_cable_clip')!.likedBy.push(DEMO_ID);
  works.find((x) => x.id === 'c_headset_hook')!.remixedFrom = { workId: 'w_demo_hook', versionId: 'v_w_demo_hook_1' };

  // A work in the demo user's recycle bin.
  works.push({
    ...works.find((x) => x.id === 'w_demo_box')!, id: 'w_demo_old', title: '旧版耳机支架', description: '', tags: [],
    currentVersionId: null, deletedAt: daysAgo(2), createdAt: daysAgo(40), updatedAt: daysAgo(2), likedBy: [], favoritedBy: [],
  });

  let seq = 0;
  const cm = (workId: string, authorId: string, body: string, d: number, h = 0, parentId: string | null = null): StoredComment => ({
    id: `cm${++seq}`, workId, parentId, authorId, body, deleted: false, hidden: false, createdAt: daysAgo(d, h), editedAt: null,
  });
  const comments: StoredComment[] = [
    cm('demo-bracket', 'u_lin', '加强筋位置很合理，我用 PETG 打了两个挂了 6 kg 的书，没问题。', 4),
    cm('demo-bracket', 'u_chen', '建议螺丝孔做成沉头，搁板贴合会更好。', 3, 5),
    cm('demo-bracket', DEMO_ID, '好建议，v3 已经改成沉头了。', 3, 1, 'cm2'),
    cm('c_cable_clip', 'u_xia', '分段拼接的榫头设计太棒了，1.4 米的桌子打了 8 段。', 1),
    cm('c_cable_clip', DEMO_ID, 'Remix 了一个开口 16 mm 的版本，粗电源线也能塞进去。', 0, 6),
    cm('c_cable_clip', 'u_mo', '谢谢！开口太大的话记得加一下槽深。', 0, 4, 'cm5'),
    cm('c_cable_clip', 'u_chen', '用 3M VHB 胶带粘了一周，没掉。', 0, 2),
    cm('c_drawer_box', 'u_mo', '堆叠定位很准，晃都不晃。', 1, 3),
    cm('c_drawer_box', 'u_xia', '能不能出一个带盖子的版本？', 1),
    cm('c_drawer_box', 'u_lin', '在做了，下周发。', 0, 20, 'cm9'),
    cm('c_pi_case', 'u_lin', '卡扣的公差刚好，X1C 0.2 层高一次成功。', 3),
    cm('c_pi_case', 'u_mo', '风扇位置能不能往 SoC 再挪 5 mm？', 2),
    cm('c_pi_case', DEMO_ID, '收藏了，周末打一个。', 1),
    cm('c_knob', 'u_lin', 'ASA 打完拿热风枪稍微烫一下表面，手感更好。', 4),
    cm('c_phone_stand', 'u_chen', '无支撑打印很赞，桌上已经摆了三个。', 6),
    cm('c_cable_comb', 'u_xia', '加微信买成品，便宜包邮 →→→', 2),
  ];

  const reports: StoredReport[] = [
    { id: 'rp1', reporterId: 'u_lin', targetType: 'comment', targetId: 'cm16', reason: 'spam', details: '评论区打广告', status: 'open', createdAt: daysAgo(1, 2), resolvedAt: null, note: null },
    { id: 'rp2', reporterId: 'u_chen', targetType: 'work', targetId: 'c_bench_clamp', reason: 'copyright', details: '和某商城卖的设计几乎一样', status: 'open', createdAt: daysAgo(0, 9), resolvedAt: null, note: null },
    { id: 'rp3', reporterId: 'u_mo', targetType: 'work', targetId: 'c_knob', reason: 'dangerous', details: '燃气相关零件不该自己打印', status: 'dismissed', createdAt: daysAgo(5), resolvedAt: daysAgo(4), note: '耐温材料已注明，属正常替换件' },
  ];

  const sessions: StoredSession[] = [
    { id: 's_demo_phone', userId: DEMO_ID, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1', ip: '10.0.0.23', createdAt: daysAgo(9), lastUsedAt: daysAgo(1, 4) },
    { id: 's_demo_win', userId: DEMO_ID, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', ip: '192.168.1.8', createdAt: daysAgo(30), lastUsedAt: daysAgo(6) },
  ];

  return { users, works, versions, files: [], comments, reports, sessions, resetTokens: {}, verifyTokens: {}, sid: null };
}

// ---------------------------------------------------------------------------

class MockPlatform implements PlatformApi {
  readonly mode = 'mock' as const;
  private db: Db;

  constructor() {
    let db: Db | null = null;
    try {
      localStorage.removeItem('forma.mockPlatform.v1');
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) db = JSON.parse(raw) as Db;
    } catch {
      db = null;
    }
    this.db = db ?? freshDb();
    if (!db) this.persist();
  }

  private persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(this.db));
    } catch {
      /* quota: keep working in memory */
    }
  }

  // ---------------- lookups / projections ----------------

  private current(): StoredUser | null {
    const s = this.db.sessions.find((x) => x.id === this.db.sid);
    const u = s ? this.db.users.find((x) => x.id === s.userId) : undefined;
    return u && !u.suspended ? u : null;
  }
  private requireMe(): StoredUser {
    const u = this.current();
    if (!u) throw unauthorized();
    return u;
  }
  private requireMod(): StoredUser {
    const u = this.requireMe();
    if (u.role === 'user') throw err(403, 'forbidden');
    return u;
  }
  private userById(id: string) {
    return this.db.users.find((u) => u.id === id);
  }
  private pub(id: string): UserPublic {
    const u = this.userById(id);
    return u
      ? { id: u.id, handle: u.handle, displayName: u.displayName, bio: u.bio, avatarUrl: u.avatarUrl }
      : { id, handle: 'deleted', displayName: '已注销用户', bio: null, avatarUrl: null };
  }
  private toMe(u: StoredUser): Me {
    return {
      id: u.id, handle: u.handle, displayName: u.displayName, bio: u.bio, avatarUrl: u.avatarUrl, email: u.email,
      emailVerified: u.emailVerified, role: u.role, hasPassword: u.password !== null, createdAt: u.createdAt,
    };
  }
  private login_(u: StoredUser, reuseSid = false): LoginResponse {
    if (u.suspended) throw err(403, 'account_suspended');
    let s = reuseSid ? this.db.sessions.find((x) => x.id === this.db.sid && x.userId === u.id) : undefined;
    if (!s) {
      s = { id: rid('s_'), userId: u.id, userAgent: navigator.userAgent, ip: '127.0.0.1', createdAt: now(), lastUsedAt: now() };
      this.db.sessions.push(s);
      this.db.sid = s.id;
    }
    s.lastUsedAt = now();
    this.persist();
    return { accessToken: `mock.${u.id}.${Date.now()}`, tokenType: 'Bearer', expiresIn: 900, refreshToken: `${s.id}.mock`, user: this.toMe(u) };
  }

  private version(id: string | null) {
    return id ? this.db.versions.find((v) => v.id === id) : undefined;
  }
  private versionsOf(workId: string) {
    return this.db.versions.filter((v) => v.workId === workId).sort((a, b) => b.number - a.number);
  }
  private filesOf(v: StoredVersion): PlatformFile[] {
    const out: PlatformFile[] = [];
    const uploaded = this.db.files.filter((f) => f.versionId === v.id).map(({ workId: _w, versionId: _v, ...f }) => (void [_w, _v], f));
    const thumb = resolveThumb(v.thumb);
    if (thumb && !uploaded.some((f) => f.kind === 'thumbnail'))
      out.push({ id: `f_${v.id}_thumb`, kind: 'thumbnail', filename: 'thumb.svg', contentType: 'image/svg+xml', size: thumb.length, sha256: '', url: thumb, createdAt: v.createdAt });
    return [...out, ...uploaded];
  }
  private toVersionMeta(v: StoredVersion): VersionMeta {
    return {
      id: v.id, number: v.number, parentVersionId: v.parentVersionId, message: v.message, agentSessionId: v.agentSessionId,
      thumbnailUrl: resolveThumb(v.thumb), createdAt: v.createdAt,
    };
  }
  private toVersion(v: StoredVersion): Version {
    return { ...this.toVersionMeta(v), script: v.script, params: clone(v.params), spec: clone(v.spec), files: this.filesOf(v) };
  }
  private stats(w: StoredWork) {
    return {
      likes: w.baseLikes + w.likedBy.length,
      favorites: w.baseFavorites + w.favoritedBy.length,
      comments: this.db.comments.filter((c) => c.workId === w.id && !c.deleted && !c.hidden).length,
      remixes: w.remixes,
      views: w.views,
    };
  }
  private toWork(w: StoredWork): Work {
    const cur = this.version(w.currentVersionId);
    return {
      id: w.id, title: w.title, description: w.description, tags: [...w.tags], visibility: w.visibility, license: w.license,
      allowRemix: w.allowRemix, currentVersionId: w.currentVersionId, publishedVersionId: w.publishedVersionId, publishedAt: w.publishedAt,
      remixedFrom: w.remixedFrom ? { ...w.remixedFrom } : null, stats: this.stats(w), thumbnailUrl: resolveThumb(cur?.thumb ?? null),
      hidden: w.hidden, hiddenReason: w.hiddenReason, deletedAt: w.deletedAt, createdAt: w.createdAt, updatedAt: w.updatedAt,
    };
  }
  private toDetail(w: StoredWork): WorkDetail {
    const cur = this.version(w.currentVersionId);
    return { ...this.toWork(w), canEdit: true, versionCount: this.versionsOf(w.id).length, currentVersion: cur ? this.toVersion(cur) : null };
  }
  private toGallery(w: StoredWork): GalleryItem {
    const me = this.current();
    const { currentVersionId: _c, hidden: _h, hiddenReason: _r, deletedAt: _d, ...rest } = this.toWork(w);
    void [_c, _h, _r, _d];
    const pubV = this.version(w.publishedVersionId);
    return {
      ...rest,
      thumbnailUrl: resolveThumb(pubV?.thumb ?? null),
      author: this.pub(w.ownerId),
      viewer: me ? { liked: w.likedBy.includes(me.id), favorited: w.favoritedBy.includes(me.id) } : null,
    };
  }
  private ownWork(id: string): StoredWork {
    const me = this.requireMe();
    const w = this.db.works.find((x) => x.id === id && x.ownerId === me.id);
    if (!w) throw notFound();
    return w;
  }
  private listed(w: StoredWork) {
    const owner = this.userById(w.ownerId);
    return w.visibility === 'public' && !!w.publishedVersionId && !w.hidden && !w.deletedAt && !!owner && !owner.suspended;
  }
  /** Published (public or unlisted) and not taken down; owners always see their own. */
  private viewableWork(id: string): StoredWork {
    const me = this.current();
    const w = this.db.works.find((x) => x.id === id);
    if (!w || w.deletedAt || !w.publishedVersionId || w.visibility === 'private') throw notFound();
    const owner = this.userById(w.ownerId);
    if ((w.hidden || !owner || owner.suspended) && w.ownerId !== me?.id && me?.role === 'user') throw notFound();
    if ((w.hidden || !owner || owner.suspended) && !me) throw notFound();
    return w;
  }
  private page<T>(all: T[], cursor: string | undefined, size = 24): Page<T> {
    const start = Math.max(0, Number(cursor ?? 0) || 0);
    return { items: all.slice(start, start + size), nextCursor: start + size < all.length ? String(start + size) : null };
  }
  private addVersion(w: StoredWork, input: Partial<StoredVersion> & { script: string }): StoredVersion {
    const number = (this.versionsOf(w.id)[0]?.number ?? 0) + 1;
    const v: StoredVersion = {
      id: rid('v_'), workId: w.id, number, parentVersionId: w.currentVersionId, message: null, agentSessionId: null, thumb: null,
      params: {}, spec: {}, createdAt: now(), ...input,
    };
    this.db.versions.push(v);
    w.currentVersionId = v.id;
    w.updatedAt = v.createdAt;
    return v;
  }
  private newWork(owner: StoredUser, base: Partial<StoredWork>, idPrefix = 'w_'): StoredWork {
    const w: StoredWork = {
      id: rid(idPrefix), ownerId: owner.id, title: '未命名零件', description: '', tags: [], visibility: 'private', license: 'CC-BY-4.0',
      allowRemix: true, currentVersionId: null, publishedVersionId: null, publishedAt: null, remixedFrom: null, hidden: false,
      hiddenReason: null, deletedAt: null, createdAt: now(), updatedAt: now(), likedBy: [], favoritedBy: [], baseLikes: 0,
      baseFavorites: 0, remixes: 0, views: 0, ...base,
    };
    this.db.works.push(w);
    return w;
  }
  private copyVersionInto(w: StoredWork, src: StoredVersion, message: string) {
    const v = this.addVersion(w, { script: src.script, params: clone(src.params), spec: clone(src.spec), thumb: src.thumb, message, parentVersionId: null });
    for (const f of this.db.files.filter((x) => x.versionId === src.id)) this.db.files.push({ ...f, id: rid('f_'), workId: w.id, versionId: v.id });
    return v;
  }
  private validTags(tags: string[] | undefined) {
    return tags ? [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 8) : undefined;
  }

  // ---------------- auth ----------------

  async register(input: { email: string; password: string; handle: string; displayName?: string }) {
    await latency();
    const email = input.email.trim().toLowerCase();
    const handle = input.handle.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw invalid('邮箱格式不正确', 'email');
    if (!HANDLE_RE.test(handle)) throw invalid('用户名需为 3–30 位小写字母、数字、_ 或 -', 'handle');
    if (input.password.length < 8) throw invalid('密码至少 8 位', 'password');
    if (this.db.users.some((u) => u.email === email)) throw err(409, 'email_taken');
    if (this.db.users.some((u) => u.handle === handle)) throw err(409, 'handle_taken');
    const u: StoredUser = {
      id: rid('u_'), email, handle, displayName: input.displayName?.trim() || handle, bio: null, avatarUrl: null, emailVerified: false,
      role: 'user', password: input.password, suspended: false, createdAt: now(),
    };
    this.db.users.push(u);
    this.issueVerify(u);
    return this.login_(u);
  }

  async login(input: { email: string; password: string }) {
    await latency();
    const id = input.email.trim().toLowerCase();
    const u = this.db.users.find((x) => x.email === id || x.handle === id);
    if (!u || u.password === null || u.password !== input.password) throw err(401, 'invalid_credentials');
    return this.login_(u);
  }

  async refresh() {
    await sleep(60);
    const u = this.current();
    if (u) return this.login_(u, true);
    if (new URLSearchParams(location.search).get('demo') === '1') {
      const demo = this.userById(DEMO_ID);
      if (demo && !demo.suspended) return this.login_(demo);
    }
    return null;
  }

  async logout() {
    await sleep(80);
    this.db.sessions = this.db.sessions.filter((s) => s.id !== this.db.sid);
    this.db.sid = null;
    this.persist();
  }

  private issueVerify(u: StoredUser) {
    const token = rid('vfy_');
    this.db.verifyTokens[token] = `${u.id}|${u.email}`;
    this.persist();
    localStorage.setItem(MOCK_VERIFY_KEY, token);
    console.info(`[mock] 邮箱验证链接: ${location.origin}/verify-email?token=${token}`);
  }

  async verifyEmail(token: string) {
    await latency();
    const [uid, email] = (this.db.verifyTokens[token] ?? '').split('|');
    const u = uid ? this.userById(uid) : undefined;
    if (!u || u.email !== email) throw err(400, 'invalid_token');
    u.emailVerified = true;
    delete this.db.verifyTokens[token];
    this.persist();
  }

  async resendVerification() {
    await latency();
    const u = this.requireMe();
    if (!u.emailVerified) this.issueVerify(u);
  }

  async forgotPassword(email: string) {
    await latency();
    const u = this.db.users.find((x) => x.email === email.trim().toLowerCase());
    // Like the real thing: same answer whether or not the account exists.
    if (!u) return;
    const token = rid('rst_');
    this.db.resetTokens[token] = u.id;
    this.persist();
    localStorage.setItem(MOCK_RESET_KEY, token);
    console.info(`[mock] 重置密码链接: ${location.origin}/reset-password?token=${token}`);
  }

  async resetPassword(token: string, password: string) {
    await latency();
    const uid = this.db.resetTokens[token];
    const u = uid ? this.userById(uid) : undefined;
    if (!u) throw err(400, 'invalid_token');
    if (password.length < 8) throw invalid('密码至少 8 位', 'password');
    u.password = password;
    delete this.db.resetTokens[token];
    // Signs out every device.
    this.db.sessions = this.db.sessions.filter((s) => s.userId !== u.id);
    this.persist();
  }

  async oauthProviders() {
    await sleep(40);
    return ['github', 'google'];
  }

  /** Mock: “signing in with GitHub” comes straight back as the demo account (via `?demo=1` on refresh). */
  oauthStartUrl(_provider: string, redirect: string) {
    void _provider;
    const path = redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/';
    return `${path}${path.includes('?') ? '&' : '?'}demo=1`;
  }

  // ---------------- me ----------------

  async me() {
    await latency();
    return this.toMe(this.requireMe());
  }

  async updateMe(patch: { displayName?: string; bio?: string; handle?: string }) {
    await latency();
    const u = this.requireMe();
    if (patch.handle !== undefined) {
      const h = patch.handle.trim().toLowerCase();
      if (!HANDLE_RE.test(h)) throw invalid('用户名需为 3–30 位小写字母、数字、_ 或 -', 'handle');
      if (this.db.users.some((x) => x.handle === h && x.id !== u.id)) throw err(409, 'handle_taken');
      u.handle = h;
    }
    if (patch.displayName !== undefined) {
      const d = patch.displayName.trim();
      if (!d || d.length > 50) throw invalid('显示名称需为 1–50 个字符', 'displayName');
      u.displayName = d;
    }
    if (patch.bio !== undefined) u.bio = patch.bio.slice(0, 500) || null;
    this.persist();
    return this.toMe(u);
  }

  async changeEmail(input: { email: string; password: string }) {
    await latency();
    const u = this.requireMe();
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw invalid('邮箱格式不正确', 'email');
    if (u.password !== null && u.password !== input.password) throw err(401, 'invalid_credentials', '密码不正确');
    if (this.db.users.some((x) => x.email === email && x.id !== u.id)) throw err(409, 'email_taken');
    u.email = email;
    u.emailVerified = false;
    // Changing the email voids every unused link.
    for (const [t, v] of Object.entries(this.db.verifyTokens)) if (v.startsWith(`${u.id}|`)) delete this.db.verifyTokens[t];
    for (const [t, v] of Object.entries(this.db.resetTokens)) if (v === u.id) delete this.db.resetTokens[t];
    this.issueVerify(u);
    return this.toMe(u);
  }

  async changePassword(input: { currentPassword?: string; newPassword: string }) {
    await latency();
    const u = this.requireMe();
    if (u.password !== null && u.password !== input.currentPassword) throw err(401, 'invalid_credentials', '当前密码不正确');
    if (input.newPassword.length < 8) throw invalid('密码至少 8 位', 'newPassword');
    u.password = input.newPassword;
    // Signs out the other devices.
    this.db.sessions = this.db.sessions.filter((s) => s.userId !== u.id || s.id === this.db.sid);
    this.persist();
  }

  async uploadAvatar(file: Blob) {
    await latency();
    const u = this.requireMe();
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw invalid('头像只支持 PNG、JPEG 或 WebP', 'file');
    if (file.size > 2 * 1024 * 1024) throw invalid('头像不能超过 2 MB', 'file');
    u.avatarUrl = await readAsDataUrl(file);
    this.persist();
    return this.toMe(u);
  }

  async deleteAvatar() {
    await latency();
    const u = this.requireMe();
    u.avatarUrl = null;
    this.persist();
    return this.toMe(u);
  }

  async sessions(): Promise<Session[]> {
    await latency();
    const u = this.requireMe();
    return this.db.sessions
      .filter((s) => s.userId === u.id)
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
      .map((s) => ({ id: s.id, userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, current: s.id === this.db.sid }));
  }

  async revokeSession(id: string) {
    await latency();
    const u = this.requireMe();
    const s = this.db.sessions.find((x) => x.id === id && x.userId === u.id);
    if (!s) throw notFound();
    this.db.sessions = this.db.sessions.filter((x) => x !== s);
    if (id === this.db.sid) this.db.sid = null;
    this.persist();
  }

  async myFavorites(cursor?: string) {
    await latency();
    const me = this.requireMe();
    const all = this.db.works.filter((w) => w.favoritedBy.includes(me.id) && this.listedOrUnlisted(w)).map((w) => this.toGallery(w));
    return this.page(all, cursor);
  }

  async myLikes(cursor?: string) {
    await latency();
    const me = this.requireMe();
    const all = this.db.works.filter((w) => w.likedBy.includes(me.id) && this.listedOrUnlisted(w)).map((w) => this.toGallery(w));
    return this.page(all, cursor);
  }
  private listedOrUnlisted(w: StoredWork) {
    return w.visibility !== 'private' && !!w.publishedVersionId && !w.hidden && !w.deletedAt;
  }

  async deleteAccount(input: { confirmHandle: string; password?: string }) {
    await latency();
    const u = this.requireMe();
    if (input.confirmHandle.trim().toLowerCase() !== u.handle) throw invalid('输入的用户名不匹配', 'confirmHandle');
    if (u.password !== null && u.password !== input.password) throw err(401, 'invalid_credentials', '密码不正确');
    const mine = new Set(this.db.works.filter((w) => w.ownerId === u.id).map((w) => w.id));
    this.db.works = this.db.works.filter((w) => !mine.has(w.id));
    this.db.versions = this.db.versions.filter((v) => !mine.has(v.workId));
    this.db.files = this.db.files.filter((f) => !mine.has(f.workId));
    this.db.comments = this.db.comments.filter((c) => !mine.has(c.workId));
    this.db.sessions = this.db.sessions.filter((s) => s.userId !== u.id);
    this.db.users = this.db.users.filter((x) => x !== u);
    this.db.sid = null;
    this.persist();
  }

  // ---------------- users ----------------

  async user(handle: string): Promise<UserProfile> {
    await latency();
    const u = this.db.users.find((x) => x.handle === handle.toLowerCase());
    if (!u || u.suspended) throw notFound();
    const works = this.db.works.filter((w) => w.ownerId === u.id && this.listed(w));
    return {
      ...this.pub(u.id),
      joinedAt: u.createdAt,
      stats: { publishedWorks: works.length, likesReceived: works.reduce((s, w) => s + this.stats(w).likes, 0) },
    };
  }

  async userWorks(handle: string, cursor?: string) {
    await latency();
    const u = this.db.users.find((x) => x.handle === handle.toLowerCase());
    if (!u || u.suspended) throw notFound();
    const all = this.db.works
      .filter((w) => w.ownerId === u.id && this.listed(w))
      .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
      .map((w) => this.toGallery(w));
    return this.page(all, cursor);
  }

  // ---------------- works ----------------

  async listWorks(input: { q?: string; sort?: WorkSort; visibility?: Visibility; trash?: boolean; cursor?: string } = {}) {
    await latency();
    const me = this.requireMe();
    const q = input.q?.trim().toLowerCase();
    const sort = input.sort ?? 'updated';
    const all = this.db.works
      .filter((w) => w.ownerId === me.id && (input.trash ? !!w.deletedAt : !w.deletedAt))
      .filter((w) => !input.visibility || w.visibility === input.visibility)
      .filter((w) => !q || [w.title, w.description, ...w.tags].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) =>
        sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt),
      )
      .map((w) => this.toWork(w));
    return this.page(all, input.cursor);
  }

  async createWork(input: Parameters<PlatformApi['createWork']>[0]) {
    await latency();
    const me = this.requireMe();
    const w = this.newWork(me, {
      title: input.title?.trim().slice(0, 120) || '未命名零件',
      description: input.description ?? '',
      tags: this.validTags(input.tags) ?? [],
      license: input.license ?? 'CC-BY-4.0',
      allowRemix: input.allowRemix ?? true,
    });
    if (input.script !== undefined)
      this.addVersion(w, { script: input.script, params: input.params ?? {}, spec: input.spec ?? {}, message: input.message ?? null, agentSessionId: input.agentSessionId ?? null });
    this.persist();
    return this.toDetail(w);
  }

  async getWork(id: string) {
    await latency();
    return this.toDetail(this.ownWork(id));
  }

  async updateWork(id: string, patch: { title?: string; description?: string; tags?: string[]; license?: string; allowRemix?: boolean }) {
    await latency();
    const w = this.ownWork(id);
    if (patch.title !== undefined) {
      const t = patch.title.trim();
      if (!t) throw invalid('标题不能为空', 'title');
      w.title = t.slice(0, 120);
    }
    if (patch.description !== undefined) w.description = patch.description;
    if (patch.tags !== undefined) w.tags = this.validTags(patch.tags)!;
    if (patch.license !== undefined) w.license = patch.license;
    if (patch.allowRemix !== undefined) w.allowRemix = patch.allowRemix;
    w.updatedAt = now();
    this.persist();
    return this.toDetail(w);
  }

  async trashWork(id: string) {
    await latency();
    const w = this.ownWork(id);
    w.deletedAt = now();
    this.persist();
  }

  async deleteWorkPermanently(id: string) {
    await latency();
    const w = this.ownWork(id);
    this.db.works = this.db.works.filter((x) => x !== w);
    this.db.versions = this.db.versions.filter((v) => v.workId !== w.id);
    this.db.files = this.db.files.filter((f) => f.workId !== w.id);
    this.db.comments = this.db.comments.filter((c) => c.workId !== w.id);
    this.persist();
  }

  async restoreWork(id: string) {
    await latency();
    const w = this.ownWork(id);
    w.deletedAt = null;
    w.updatedAt = now();
    this.persist();
    return this.toDetail(w);
  }

  async duplicateWork(id: string, title?: string) {
    await latency();
    const me = this.requireMe();
    const src = this.ownWork(id);
    // Copies of demo-* works keep the prefix so the mock workbench seeds a model for them.
    const copy = this.newWork(
      me,
      { title: title?.trim() || `${src.title} 副本`, description: src.description, tags: [...src.tags], license: src.license, allowRemix: src.allowRemix },
      src.id.startsWith('demo') ? 'demo-' : 'w_',
    );
    const cur = this.version(src.currentVersionId);
    if (cur) this.copyVersionInto(copy, cur, `复制自“${src.title}” v${cur.number}`);
    this.persist();
    return this.toDetail(copy);
  }

  async listVersions(id: string) {
    await latency();
    const w = this.ownWork(id);
    return this.versionsOf(w.id).map((v) => this.toVersionMeta(v));
  }

  async getVersion(id: string, versionId: string) {
    await latency();
    const w = this.ownWork(id);
    const v = this.db.versions.find((x) => x.id === versionId && x.workId === w.id);
    if (!v) throw notFound();
    return this.toVersion(v);
  }

  async createVersion(id: string, input: { script: string; params?: Record<string, unknown>; spec?: Record<string, unknown>; message?: string; agentSessionId?: string; parentVersionId?: string }) {
    await latency();
    const w = this.ownWork(id);
    if (typeof input.script !== 'string') throw invalid('缺少 script', 'script');
    const prev = this.version(w.currentVersionId);
    const v = this.addVersion(w, {
      script: input.script, params: input.params ?? {}, spec: input.spec ?? {}, message: input.message ?? null,
      agentSessionId: input.agentSessionId ?? null, parentVersionId: input.parentVersionId ?? w.currentVersionId,
      // No thumbnail upload in mock mode: keep the previous picture so cards don't go blank.
      thumb: prev?.thumb ?? null,
    });
    this.persist();
    return this.toVersion(v);
  }

  async restoreVersion(id: string, versionId: string) {
    await latency();
    const w = this.ownWork(id);
    const src = this.db.versions.find((x) => x.id === versionId && x.workId === w.id);
    if (!src) throw notFound();
    const v = this.copyVersionInto(w, src, `恢复自 v${src.number}`);
    v.parentVersionId = src.id;
    this.persist();
    return this.toVersion(v);
  }

  async uploadVersionFile(id: string, versionId: string, kind: FileKind, file: Blob, filename: string) {
    await latency();
    const w = this.ownWork(id);
    const v = this.db.versions.find((x) => x.id === versionId && x.workId === w.id);
    if (!v) throw notFound();
    // Only images are kept as data URLs; other files would blow the localStorage quota.
    const url = file.type.startsWith('image/') && file.size < 512 * 1024 ? await readAsDataUrl(file) : '';
    if (kind === 'thumbnail') {
      this.db.files = this.db.files.filter((f) => !(f.versionId === v.id && f.kind === 'thumbnail'));
      if (url) v.thumb = url;
    }
    const f: StoredFile = {
      id: rid('f_'), workId: w.id, versionId: v.id, kind, filename, contentType: file.type || 'application/octet-stream', size: file.size,
      sha256: '', url, createdAt: now(),
    };
    this.db.files.push(f);
    this.persist();
    const { workId: _w, versionId: _v, ...out } = f;
    void [_w, _v];
    return out;
  }

  async exportWork(id: string, versionId?: string) {
    await latency();
    const w = this.ownWork(id);
    const v = this.version(versionId ?? w.currentVersionId);
    if (versionId && (!v || v.workId !== w.id)) throw notFound();
    const bundle = {
      format: 'forma-work@1',
      exportedAt: now(),
      work: { title: w.title, description: w.description, tags: w.tags, license: w.license, allowRemix: w.allowRemix },
      version: v ? { number: v.number, script: v.script, params: v.params, spec: v.spec, message: v.message } : null,
      files: [],
    };
    const slug = w.title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'work';
    return { blob: new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }), filename: `${slug}.forma.json` };
  }

  async importWork(bundle: unknown) {
    await latency();
    const me = this.requireMe();
    const b = bundle as { format?: string; work?: Partial<StoredWork>; version?: { script?: string; params?: Record<string, unknown>; spec?: Record<string, unknown>; message?: string } | null };
    if (!b || typeof b !== 'object' || b.format !== 'forma-work@1' || !b.work) throw invalid('不是有效的 .forma.json 文件', 'format');
    const w = this.newWork(me, {
      title: `${String(b.work.title ?? '导入的作品').slice(0, 110)}`,
      description: String(b.work.description ?? ''),
      tags: this.validTags(Array.isArray(b.work.tags) ? b.work.tags.map(String) : []) ?? [],
      license: typeof b.work.license === 'string' ? b.work.license : 'CC-BY-4.0',
      allowRemix: b.work.allowRemix !== false,
    });
    if (b.version && typeof b.version.script === 'string')
      this.addVersion(w, { script: b.version.script, params: b.version.params ?? {}, spec: b.version.spec ?? {}, message: '从文件导入' });
    this.persist();
    return this.toDetail(w);
  }

  async publishWork(id: string, input: PublishInput) {
    await latency();
    const w = this.ownWork(id);
    if (w.deletedAt) throw invalid('回收站里的作品不能发布');
    const vid = input.versionId ?? w.currentVersionId;
    if (!vid || !this.db.versions.some((v) => v.id === vid && v.workId === w.id)) throw invalid('还没有可以发布的版本，先在工作台保存一个版本', 'versionId');
    if (input.title !== undefined) {
      if (!input.title.trim()) throw invalid('标题不能为空', 'title');
      w.title = input.title.trim().slice(0, 120);
    }
    if (input.description !== undefined) w.description = input.description;
    if (input.tags !== undefined) w.tags = this.validTags(input.tags)!;
    if (input.license !== undefined) w.license = input.license;
    if (input.allowRemix !== undefined) w.allowRemix = input.allowRemix;
    w.visibility = input.visibility ?? 'public';
    w.publishedVersionId = vid;
    w.publishedAt ??= now();
    w.updatedAt = now();
    this.persist();
    return this.toDetail(w);
  }

  async unpublishWork(id: string) {
    await latency();
    const w = this.ownWork(id);
    w.visibility = 'private';
    w.publishedVersionId = null;
    w.publishedAt = null;
    w.updatedAt = now();
    this.persist();
    return this.toDetail(w);
  }

  // ---------------- community ----------------

  async listCommunity(input: { sort: CommunitySort; q?: string; tag?: string; cursor?: string }) {
    await latency();
    const q = input.q?.trim().toLowerCase();
    const score = (w: StoredWork) => {
      const s = this.stats(w);
      const raw = s.likes + 2 * s.favorites + 3 * s.remixes + 2 * s.comments;
      if (input.sort === 'top') return raw;
      const ageDays = (Date.now() - Date.parse(w.publishedAt ?? w.createdAt)) / 86400000;
      return raw / Math.pow(ageDays + 2, 0.8);
    };
    const all = this.db.works
      .filter((w) => this.listed(w))
      .filter((w) => !input.tag || w.tags.includes(input.tag))
      .filter((w) => !q || [w.title, w.description, ...w.tags, this.pub(w.ownerId).displayName].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) => (input.sort === 'new' ? (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') : score(b) - score(a)))
      .map((w) => this.toGallery(w));
    return this.page(all, input.cursor, 12);
  }

  async communityTags() {
    await sleep(80);
    const counts = new Map<string, number>();
    for (const w of this.db.works) if (this.listed(w)) for (const t of w.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN')).slice(0, 40);
  }

  async getCommunityWork(id: string): Promise<CommunityWorkDetail> {
    await latency();
    const w = this.viewableWork(id);
    w.views += 1;
    this.persist();
    const me = this.current();
    const g = this.toGallery(w);
    const v = this.version(w.publishedVersionId)!;
    const src = w.remixedFrom ? this.db.works.find((x) => x.id === w.remixedFrom!.workId) : undefined;
    return {
      ...g,
      remixedFrom: src ? { workId: src.id, title: src.title, authorHandle: this.pub(src.ownerId).handle } : null,
      publishedVersion: {
        id: v.id, number: v.number, script: v.script, params: clone(v.params), spec: clone(v.spec), message: v.message, createdAt: v.createdAt,
        files: this.filesOf(v),
      },
      viewer: me ? { liked: w.likedBy.includes(me.id), favorited: w.favoritedBy.includes(me.id), isOwner: w.ownerId === me.id } : null,
    };
  }

  async listRemixes(id: string, cursor?: string) {
    await latency();
    const w = this.viewableWork(id);
    const all = this.db.works.filter((x) => x.remixedFrom?.workId === w.id && this.listed(x)).map((x) => this.toGallery(x));
    return this.page(all, cursor, 12);
  }

  async like(id: string, on: boolean) {
    await sleep(120);
    const me = this.requireMe();
    const w = this.viewableWork(id);
    w.likedBy = w.likedBy.filter((x) => x !== me.id);
    if (on) w.likedBy.push(me.id);
    this.persist();
    return { liked: on, count: this.stats(w).likes };
  }

  async favorite(id: string, on: boolean) {
    await sleep(120);
    const me = this.requireMe();
    const w = this.viewableWork(id);
    w.favoritedBy = w.favoritedBy.filter((x) => x !== me.id);
    if (on) w.favoritedBy.push(me.id);
    this.persist();
    return { favorited: on, count: this.stats(w).favorites };
  }

  private toComment(c: StoredComment): Comment {
    const me = this.current();
    const gone = c.deleted || c.hidden;
    return {
      id: c.id, parentId: c.parentId, body: gone ? '' : c.body, deleted: c.deleted, hidden: c.hidden,
      author: c.deleted ? null : this.pub(c.authorId), createdAt: c.createdAt, editedAt: c.editedAt,
      canEdit: !!me && me.id === c.authorId && !c.deleted,
    };
  }

  async listComments(id: string, cursor?: string) {
    await latency();
    const w = this.viewableWork(id);
    const all = this.db.comments
      .filter((c) => c.workId === w.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => this.toComment(c));
    return this.page(all, cursor, 50);
  }

  async addComment(id: string, body: string, parentId?: string) {
    await latency();
    const me = this.requireMe();
    const w = this.viewableWork(id);
    const text = body.trim();
    if (!text) throw invalid('评论不能为空', 'body');
    if (text.length > 2000) throw invalid('评论最多 2000 字', 'body');
    let parent: string | null = null;
    if (parentId) {
      const p = this.db.comments.find((c) => c.id === parentId && c.workId === w.id);
      if (!p) throw notFound();
      // Only one level of replies: a reply to a reply goes under the top-level comment.
      parent = p.parentId ?? p.id;
    }
    const c: StoredComment = { id: rid('cm_'), workId: w.id, parentId: parent, authorId: me.id, body: text, deleted: false, hidden: false, createdAt: now(), editedAt: null };
    this.db.comments.push(c);
    this.persist();
    return this.toComment(c);
  }

  async editComment(commentId: string, body: string) {
    await latency();
    const me = this.requireMe();
    const c = this.db.comments.find((x) => x.id === commentId);
    if (!c || c.deleted) throw notFound();
    if (c.authorId !== me.id) throw err(403, 'forbidden');
    const text = body.trim();
    if (!text || text.length > 2000) throw invalid('评论需为 1–2000 字', 'body');
    c.body = text;
    c.editedAt = now();
    this.persist();
    return this.toComment(c);
  }

  async deleteComment(commentId: string) {
    await latency();
    const me = this.requireMe();
    const c = this.db.comments.find((x) => x.id === commentId);
    if (!c || c.deleted) throw notFound();
    const w = this.db.works.find((x) => x.id === c.workId);
    if (c.authorId !== me.id && w?.ownerId !== me.id && me.role === 'user') throw err(403, 'forbidden');
    c.deleted = true;
    this.persist();
  }

  async remix(id: string, title?: string) {
    await latency();
    const me = this.requireMe();
    const src = this.viewableWork(id);
    if (!src.allowRemix && src.ownerId !== me.id) throw err(403, 'forbidden', '作者未允许 Remix 这个作品');
    const pv = this.version(src.publishedVersionId)!;
    // demo- prefix: the mock workbench seeds a model for these so there's something to tweak.
    const w = this.newWork(
      me,
      {
        title: title?.trim() || `${src.title}（Remix）`, description: src.description, tags: [...src.tags], license: src.license,
        remixedFrom: { workId: src.id, versionId: pv.id },
      },
      'demo-',
    );
    this.copyVersionInto(w, pv, `Remix 自 @${this.pub(src.ownerId).handle} 的 v${pv.number}`);
    src.remixes += 1;
    this.persist();
    return { ...this.toWork(w), canEdit: true };
  }

  async report(input: { targetType: ReportTargetType; targetId: string; reason: ReportReason; details?: string }) {
    await latency();
    const me = this.requireMe();
    const exists =
      input.targetType === 'work' ? this.db.works.some((w) => w.id === input.targetId)
      : input.targetType === 'comment' ? this.db.comments.some((c) => c.id === input.targetId)
      : this.db.users.some((u) => u.id === input.targetId);
    if (!exists) throw notFound();
    if (this.db.reports.some((r) => r.reporterId === me.id && r.targetType === input.targetType && r.targetId === input.targetId)) throw err(409, 'already_reported');
    const r: StoredReport = {
      id: rid('rp_'), reporterId: me.id, targetType: input.targetType, targetId: input.targetId, reason: input.reason,
      details: input.details?.trim() || null, status: 'open', createdAt: now(), resolvedAt: null, note: null,
    };
    this.db.reports.push(r);
    // 5 distinct open reports hide the work / comment until a moderator looks at it.
    const open = new Set(this.db.reports.filter((x) => x.status === 'open' && x.targetType === r.targetType && x.targetId === r.targetId).map((x) => x.reporterId));
    if (open.size >= 5) this.setHidden(r.targetType, r.targetId, true, '多人举报，等待审核');
    this.persist();
    return { id: r.id };
  }

  // ---------------- admin ----------------

  private setHidden(type: ReportTargetType, id: string, hidden: boolean, reason: string | null) {
    if (type === 'work') {
      const w = this.db.works.find((x) => x.id === id);
      if (w) {
        w.hidden = hidden;
        w.hiddenReason = hidden ? reason : null;
      }
    } else if (type === 'comment') {
      const c = this.db.comments.find((x) => x.id === id);
      if (c) c.hidden = hidden;
    }
  }

  private targetPreview(r: StoredReport): AdminReport['target'] {
    if (r.targetType === 'work') {
      const w = this.db.works.find((x) => x.id === r.targetId);
      return w ? { title: w.title, hidden: w.hidden, workId: w.id, author: this.pub(w.ownerId), thumbnailUrl: this.toWork(w).thumbnailUrl } : null;
    }
    if (r.targetType === 'comment') {
      const c = this.db.comments.find((x) => x.id === r.targetId);
      return c ? { body: c.body, hidden: c.hidden, workId: c.workId, author: this.pub(c.authorId) } : null;
    }
    const u = this.userById(r.targetId);
    return u ? { handle: u.handle, displayName: u.displayName, suspended: u.suspended } : null;
  }

  async adminReports(input: { status: ReportStatus; cursor?: string }) {
    await latency();
    this.requireMod();
    const all: AdminReport[] = this.db.reports
      .filter((r) => r.status === input.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({
        id: r.id, targetType: r.targetType, targetId: r.targetId, reason: r.reason, details: r.details, status: r.status,
        createdAt: r.createdAt, resolvedAt: r.resolvedAt, note: r.note, reporter: this.pub(r.reporterId), target: this.targetPreview(r),
      }));
    return this.page(all, input.cursor);
  }

  async resolveReport(id: string, input: { status: Exclude<ReportStatus, 'open'>; action?: ModerationAction; note?: string }) {
    await latency();
    const mod = this.requireMod();
    const r = this.db.reports.find((x) => x.id === id);
    if (!r) throw notFound();
    const action = input.action ?? 'none';
    const ownerId =
      r.targetType === 'work' ? this.db.works.find((w) => w.id === r.targetId)?.ownerId
      : r.targetType === 'comment' ? this.db.comments.find((c) => c.id === r.targetId)?.authorId
      : r.targetId;
    if (action === 'suspend_user') {
      const u = ownerId ? this.userById(ownerId) : undefined;
      if (!u) throw notFound();
      if (u.role !== 'user' && mod.role !== 'admin') throw err(403, 'forbidden', '封禁版主或管理员需要管理员权限');
      if (u.id === mod.id) throw invalid('不能封禁自己');
      u.suspended = true;
      this.db.sessions = this.db.sessions.filter((s) => s.userId !== u.id);
    }
    if (action === 'hide') this.setHidden(r.targetType, r.targetId, true, input.note?.trim() || '违反社区规范');
    if (action === 'unhide') this.setHidden(r.targetType, r.targetId, false, null);
    // Dismissing restores anything that was auto-hidden by reports.
    if (input.status === 'dismissed') {
      const w = r.targetType === 'work' ? this.db.works.find((x) => x.id === r.targetId) : undefined;
      if (w?.hiddenReason === '多人举报，等待审核') this.setHidden('work', w.id, false, null);
      if (r.targetType === 'comment') this.setHidden('comment', r.targetId, false, null);
    }
    for (const x of this.db.reports)
      if (x.status === 'open' && x.targetType === r.targetType && x.targetId === r.targetId) {
        x.status = input.status;
        x.resolvedAt = now();
        x.note = input.note?.trim() || null;
      }
    this.persist();
  }
}

export const mockPlatform: PlatformApi = new MockPlatform();
