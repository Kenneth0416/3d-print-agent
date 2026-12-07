// In-browser stand-in for platform/ (docs/platform-api.md): accounts, works and community,
// persisted in localStorage so reloads keep the session and everything the user did.
import type { PlatformApi } from '../client';
import {
  ApiError,
  type AuthResult,
  type Comment,
  type CommunityWork,
  type Page,
  type PublicUser,
  type User,
  type Visibility,
  type Work,
  type WorkVersion,
} from '../platformTypes';

const STORE_KEY = 'forma.mockPlatform.v1';
/** Where the mock leaves the last password-reset token (the forgot page shows it as a link). */
export const MOCK_RESET_KEY = 'forma.mock.lastResetToken';

type Param = NonNullable<CommunityWork['params']>[number];

interface StoredUser extends User {
  password: string;
}

interface StoredWork extends Work {
  likedBy: string[];
  favoritedBy: string[];
  /** Counts from people that don't exist in the mock (seed realism). */
  baseLikes: number;
  baseFavorites: number;
  remixes: number;
  publishedAt?: string;
  params?: Param[];
}

interface Db {
  users: StoredUser[];
  works: StoredWork[];
  comments: Record<string, Comment[]>;
  versions: Record<string, WorkVersion[]>;
  reports: Array<{ workId: string; userId: string | null; reason: string; at: string }>;
  resetTokens: Record<string, string>;
  session: { userId: string } | null;
}

// ---------------------------------------------------------------------------
// helpers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const latency = () => sleep(150 + Math.random() * 150);
const rid = (p: string) => `${p}${Math.random().toString(36).slice(2, 10)}`;
const now = () => new Date().toISOString();
const daysAgo = (d: number, h = 0) => new Date(Date.now() - d * 86400000 - h * 3600000).toISOString();
const clone = <T>(v: T): T => structuredClone(v);

const notFound = () => new ApiError(404, 'not_found', '作品不存在或已被删除');
const unauthorized = () => new ApiError(401, 'unauthorized', '请先登录');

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

// ---------------------------------------------------------------------------
// seed data

const DEMO_ID = 'u_demo';

function seedUsers(): StoredUser[] {
  const u = (id: string, handle: string, displayName: string, bio: string, d: number): StoredUser => ({
    id, handle, displayName, bio, email: `${handle}@forma.dev`, password: 'forma1234', createdAt: daysAgo(d),
  });
  return [
    u(DEMO_ID, 'demo', '演示用户', '在家用 Bambu A1 打印各种生活小零件。', 120),
    u('u_lin', 'linmaker', '林工', '机械工程师，业余做桌面收纳和工作室夹具。', 400),
    u('u_xia', 'xiaoxia3d', '小夏', 'PETG 爱好者 / 喜欢可参数化的设计', 300),
    u('u_chen', 'chen_print', '陈师傅', '维修店老板，专做各种替换零件。', 520),
    u('u_mo', 'momo', '默默', '桌搭 & 线缆整理强迫症', 210),
  ];
}

function pubOf(u: StoredUser): PublicUser {
  return { id: u.id, handle: u.handle, displayName: u.displayName, avatarUrl: u.avatarUrl };
}

function seedWorks(): { works: StoredWork[]; comments: Record<string, Comment[]> } {
  const users = seedUsers();
  const byId = (id: string) => users.find((x) => x.id === id)!;
  const w = (
    o: Partial<StoredWork> & Pick<StoredWork, 'id' | 'title' | 'ownerId'>,
    shape: string | null,
    hue: number,
  ): StoredWork => ({
    description: '',
    tags: [],
    visibility: 'public',
    projectId: o.id,
    versionCount: 3,
    printer: 'bambu-a1',
    material: 'pla',
    createdAt: daysAgo(30),
    updatedAt: daysAgo(2),
    likedBy: [],
    favoritedBy: [],
    baseLikes: 0,
    baseFavorites: 0,
    remixes: 0,
    thumbUrl: shape ? isoThumb(SHAPES[shape], hue) : undefined,
    ...o,
  });
  const p = (name: string, label: string, value: number, min: number, max: number, step = 1, unit = 'mm'): Param => ({ name, label, value, min, max, step, unit });

  const works: StoredWork[] = [
    // --- the demo user's own works ---
    w({
      id: 'demo-bracket', projectId: 'demo-bracket', ownerId: DEMO_ID, title: '搁板 L 形支架',
      description: '承重 5 kg 的搁板支架，两颗 M4 螺丝固定，带加强筋。', tags: ['支架', '家居'],
      stats: { grams: 38, printMinutes: 106 }, versionCount: 4, createdAt: daysAgo(6), updatedAt: daysAgo(0, 3),
      publishedAt: daysAgo(5), baseLikes: 42, baseFavorites: 17, remixes: 3,
      params: [p('L', '水平长度', 80, 40, 160), p('H', '竖直高度', 60, 30, 120), p('W', '宽度', 20, 12, 40), p('T', '壁厚', 4, 2.4, 8, 0.2)],
    }, 'bracket', 210),
    w({
      id: 'w_demo_box', ownerId: DEMO_ID, title: '抽屉分隔收纳盒', visibility: 'private',
      description: '适配宜家 ALEX 抽屉的两格收纳盒。', tags: ['收纳盒'], stats: { grams: 64, printMinutes: 188 },
      versionCount: 2, createdAt: daysAgo(12), updatedAt: daysAgo(4),
    }, 'box', 150),
    w({
      id: 'w_demo_hook', ownerId: DEMO_ID, title: '门后挂钩', visibility: 'unlisted',
      description: '卡在门板上的免打孔挂钩，门厚 38–42 mm。', tags: ['挂钩', '家居'], stats: { grams: 21, printMinutes: 54 },
      versionCount: 1, createdAt: daysAgo(20), updatedAt: daysAgo(9), publishedAt: daysAgo(9),
    }, 'hook', 30),

    // --- community ---
    w({
      id: 'c_cable_clip', ownerId: 'u_mo', title: '桌底线缆整理槽',
      description: '贴在桌板下面的走线槽，开口朝下方便塞线，3M 双面胶或 M3 螺丝固定都行。分段打印再拼接，适配任何长度的桌子。',
      tags: ['线缆整理', '桌搭'], stats: { grams: 46, printMinutes: 132 }, material: 'petg',
      publishedAt: daysAgo(1, 4), createdAt: daysAgo(3), baseLikes: 318, baseFavorites: 141, remixes: 27,
      params: [p('len', '单段长度', 180, 80, 240), p('gap', '开口宽度', 12, 6, 24), p('depth', '槽深', 18, 10, 40)],
    }, 'cable', 190),
    w({
      id: 'c_drawer_box', ownerId: 'u_lin', title: '可堆叠螺丝收纳盒',
      description: '底部带定位凸台，可以无限堆叠。每格 30×40，放 M2–M5 螺丝刚好。',
      tags: ['收纳盒', '工作室'], stats: { grams: 88, printMinutes: 241 },
      publishedAt: daysAgo(2), createdAt: daysAgo(4), baseLikes: 512, baseFavorites: 268, remixes: 61,
      params: [p('cols', '列数', 3, 1, 6, 1, '格'), p('rows', '行数', 2, 1, 4, 1, '格'), p('h', '高度', 28, 16, 60)],
    }, 'box', 95),
    w({
      id: 'c_pipe_clamp', ownerId: 'u_chen', title: '20 mm 水管卡扣',
      description: '阳台晾衣杆和水管用的 U 形卡扣，单孔 M4 沉头。PETG 打印，户外半年无变形。',
      tags: ['夹具', '替换零件'], stats: { grams: 9, printMinutes: 22 }, material: 'petg',
      publishedAt: daysAgo(3), createdAt: daysAgo(5), baseLikes: 127, baseFavorites: 48, remixes: 9,
      params: [p('d', '管径', 20, 10, 40, 0.5)],
    }, 'clip', 20),
    w({
      id: 'c_pi_case', ownerId: 'u_xia', title: '树莓派 5 散热外壳',
      description: '顶部格栅散热，侧面开 USB-C 和 HDMI 孔，卡扣合盖无需螺丝。主动散热风扇位预留。',
      tags: ['外壳', '电子'], stats: { grams: 72, printMinutes: 215 }, material: 'petg', printer: 'bambu-x1c',
      publishedAt: daysAgo(4), createdAt: daysAgo(9), baseLikes: 689, baseFavorites: 402, remixes: 44,
    }, 'case', 260),
    w({
      id: 'c_knob', ownerId: 'u_chen', title: '燃气灶旋钮替换件',
      description: '原厂旋钮裂了买不到，量了一下 D 形轴 6 mm 自己画了一个。耐温建议用 ASA。',
      tags: ['替换零件', '厨房'], stats: { grams: 12, printMinutes: 38 }, material: 'asa', printer: 'prusa-mk4s',
      publishedAt: daysAgo(6), createdAt: daysAgo(8), baseLikes: 203, baseFavorites: 91, remixes: 15,
      params: [p('shaft', 'D 轴直径', 6, 4, 10, 0.1), p('dia', '旋钮直径', 38, 25, 60)],
    }, 'knob', 0),
    w({
      id: 'c_phone_stand', ownerId: 'u_xia', title: '可调角度手机支架',
      description: '三档角度，底部留了充电线孔。一体打印无需支撑。',
      tags: ['支架', '桌搭'], stats: { grams: 54, printMinutes: 149 },
      publishedAt: daysAgo(8), createdAt: daysAgo(12), baseLikes: 431, baseFavorites: 175, remixes: 38,
      params: [p('angle', '倾角', 65, 45, 80, 5, '°'), p('slot', '手机厚度', 12, 8, 18, 0.5)],
    }, 'stand', 330),
    w({
      id: 'c_bench_clamp', ownerId: 'u_lin', title: '台钳软口垫',
      description: '磁吸式台钳软口，夹木件和铝型材不留痕。TPU 打印，内嵌 10×3 磁铁。',
      tags: ['夹具', '工作室'], stats: { grams: 31, printMinutes: 97 }, material: 'tpu',
      publishedAt: daysAgo(10), createdAt: daysAgo(14), baseLikes: 96, baseFavorites: 52, remixes: 4,
    }, 'clip', 120),
    w({
      id: 'c_hinge', ownerId: 'u_chen', title: '柜门合页替换件',
      description: '老式柜门塑料合页，一体打印活动铰链（print-in-place），间隙 0.3 mm。',
      tags: ['替换零件', '家居'], stats: { grams: 15, printMinutes: 46 }, material: 'petg',
      publishedAt: daysAgo(13), createdAt: daysAgo(15), baseLikes: 158, baseFavorites: 66, remixes: 12,
      params: [p('gap', '铰链间隙', 0.3, 0.15, 0.6, 0.05)],
    }, 'hinge', 45),
    w({
      id: 'c_headset_hook', ownerId: 'u_mo', title: '桌边耳机挂钩',
      description: '夹在桌边的耳机挂钩，桌板厚度 15–30 mm 可调，带硅胶垫槽。',
      tags: ['支架', '桌搭'], stats: { grams: 34, printMinutes: 90 },
      publishedAt: daysAgo(16), createdAt: daysAgo(18), baseLikes: 274, baseFavorites: 99, remixes: 21,
      params: [p('desk', '桌板厚度', 25, 15, 30)],
    }, 'hook', 280),
    w({
      id: 'c_spool', ownerId: 'u_lin', title: '耗材线轴适配器',
      description: '把 1 kg 纸线轴适配到标准 AMS 料架，防止纸屑掉落。',
      tags: ['3D 打印机', '替换零件'], stats: { grams: 40, printMinutes: 112 }, material: 'petg', printer: 'bambu-x1c',
      publishedAt: daysAgo(21), createdAt: daysAgo(25), baseLikes: 365, baseFavorites: 188, remixes: 17,
    }, 'spool', 170),
    w({
      id: 'c_cable_comb', ownerId: 'u_mo', title: '网线理线梳',
      description: '机柜里理网线用的梳子，24 根 Cat6 一排。',
      tags: ['线缆整理'], stats: { grams: 7, printMinutes: 18 },
      publishedAt: daysAgo(27), createdAt: daysAgo(28), baseLikes: 64, baseFavorites: 30, remixes: 2,
      params: [p('n', '线数', 24, 4, 48, 1, '根'), p('d', '线径', 6.2, 4, 8, 0.1)],
    }, 'cable', 60),
  ];
  // The demo user favourited/liked a couple of works so 收藏 isn't empty.
  for (const id of ['c_pi_case', 'c_drawer_box']) {
    const x = works.find((v) => v.id === id)!;
    x.likedBy.push(DEMO_ID);
    x.favoritedBy.push(DEMO_ID);
  }
  const remixed = works.find((x) => x.id === 'c_headset_hook')!;
  remixed.remixOf = { id: 'w_demo_hook', title: '门后挂钩', owner: pubOf(byId(DEMO_ID)) };

  const cm = (id: string, author: string, body: string, d: number, h = 0): Comment => ({
    id, author: pubOf(byId(author)), body, createdAt: daysAgo(d, h),
  });
  const comments: Record<string, Comment[]> = {
    'demo-bracket': [
      cm('cm1', 'u_lin', '加强筋位置很合理，我用 PETG 打了两个挂了 6 kg 的书，没问题。', 4),
      cm('cm2', 'u_chen', '建议螺丝孔做成沉头，搁板贴合会更好。', 3, 5),
    ],
    c_cable_clip: [
      cm('cm3', 'u_xia', '分段拼接的榫头设计太棒了，1.4 米的桌子打了 8 段。', 1),
      cm('cm4', DEMO_ID, 'Remix 了一个开口 16 mm 的版本，粗电源线也能塞进去。', 0, 6),
      cm('cm5', 'u_chen', '用 3M VHB 胶带粘了一周，没掉。', 0, 2),
    ],
    c_drawer_box: [
      cm('cm6', 'u_mo', '堆叠定位很准，晃都不晃。', 1, 3),
      cm('cm7', 'u_xia', '能不能出一个带盖子的版本？', 1),
    ],
    c_pi_case: [
      cm('cm8', 'u_lin', '卡扣的公差刚好，X1C 0.2 层高一次成功。', 3),
      cm('cm9', 'u_mo', '风扇位置能不能往 SoC 再挪 5 mm？', 2),
      cm('cm10', DEMO_ID, '收藏了，周末打一个。', 1),
    ],
    c_knob: [cm('cm11', 'u_lin', 'ASA 打完拿热风枪稍微烫一下表面，手感更好。', 4)],
    c_phone_stand: [cm('cm12', 'u_chen', '无支撑打印很赞，桌上已经摆了三个。', 6)],
  };
  for (const x of works) x.publishedAt ??= x.visibility === 'public' ? x.createdAt : undefined;
  return { works, comments };
}

function freshDb(): Db {
  const { works, comments } = seedWorks();
  return { users: seedUsers(), works, comments, versions: {}, reports: [], resetTokens: {}, session: null };
}

// ---------------------------------------------------------------------------

class MockPlatform implements PlatformApi {
  readonly mode = 'mock' as const;
  private db: Db;

  constructor() {
    let db: Db | null = null;
    try {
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

  private current(): StoredUser | null {
    const s = this.db.session;
    return s ? this.db.users.find((u) => u.id === s.userId) ?? null : null;
  }
  private requireMe(): StoredUser {
    const u = this.current();
    if (!u) throw unauthorized();
    return u;
  }
  private user(id: string) {
    return this.db.users.find((u) => u.id === id);
  }
  private publicUser(id: string): PublicUser {
    const u = this.user(id);
    return u ? pubOf(u) : { id, handle: 'unknown', displayName: '已注销用户' };
  }
  private auth(u: StoredUser): AuthResult {
    this.db.session = { userId: u.id };
    this.persist();
    return { accessToken: `mock.${u.id}.${Date.now()}`, user: this.toUser(u) };
  }
  private toUser(u: StoredUser): User {
    const { password: _pw, ...rest } = u;
    void _pw;
    return clone(rest);
  }
  private toWork(w: StoredWork): Work {
    const { likedBy: _a, favoritedBy: _b, baseLikes: _c, baseFavorites: _d, remixes: _e, publishedAt: _f, params: _g, ...rest } = w;
    void [_a, _b, _c, _d, _e, _f, _g];
    return clone(rest);
  }
  private toCommunity(w: StoredWork): CommunityWork {
    const me = this.current();
    return {
      ...this.toWork(w),
      owner: this.publicUser(w.ownerId),
      likes: w.baseLikes + w.likedBy.length,
      favorites: w.baseFavorites + w.favoritedBy.length,
      comments: (this.db.comments[w.id] ?? []).length,
      remixes: w.remixes,
      likedByMe: !!me && w.likedBy.includes(me.id),
      favoritedByMe: !!me && w.favoritedBy.includes(me.id),
      publishedAt: w.publishedAt ?? w.updatedAt,
      params: w.params ? clone(w.params) : undefined,
    };
  }
  private ownWork(id: string): StoredWork {
    const me = this.requireMe();
    const w = this.db.works.find((x) => (x.id === id || x.projectId === id) && x.ownerId === me.id);
    if (!w) throw notFound();
    return w;
  }
  private visibleWork(id: string): StoredWork {
    const me = this.current();
    const w = this.db.works.find((x) => x.id === id);
    if (!w || (w.visibility === 'private' && w.ownerId !== me?.id)) throw notFound();
    return w;
  }
  private page<T>(all: T[], cursor: string | undefined, size: number): Page<T> {
    const start = Math.max(0, Number(cursor ?? 0) || 0);
    const items = all.slice(start, start + size);
    return { items, nextCursor: start + size < all.length ? String(start + size) : null };
  }
  private newWork(owner: StoredUser, base: Partial<StoredWork> & { title: string }, demoProject = false): StoredWork {
    const id = demoProject ? rid('demo-') : rid('w_');
    return {
      description: '',
      tags: [],
      visibility: 'private',
      versionCount: 0,
      likedBy: [],
      favoritedBy: [],
      baseLikes: 0,
      baseFavorites: 0,
      remixes: 0,
      createdAt: now(),
      updatedAt: now(),
      ...base,
      id,
      projectId: id,
      ownerId: owner.id,
      publishedAt: undefined,
    };
  }

  // ---------------- auth ----------------

  async register(input: { email: string; password: string; handle: string }) {
    await latency();
    const email = input.email.trim().toLowerCase();
    const handle = input.handle.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new ApiError(400, 'invalid_email', '邮箱格式不正确');
    if (!/^[a-z0-9_]{3,20}$/.test(handle)) throw new ApiError(400, 'invalid_handle', '用户名只能包含小写字母、数字和下划线，3–20 位');
    if (input.password.length < 8) throw new ApiError(400, 'weak_password', '密码至少 8 位');
    if (this.db.users.some((u) => u.email === email)) throw new ApiError(409, 'email_taken', '该邮箱已注册');
    if (this.db.users.some((u) => u.handle === handle)) throw new ApiError(409, 'handle_taken', '该用户名已被占用');
    const u: StoredUser = { id: rid('u_'), email, handle, displayName: handle, password: input.password, createdAt: now() };
    this.db.users.push(u);
    return this.auth(u);
  }

  async login(input: { email: string; password: string }) {
    await latency();
    const email = input.email.trim().toLowerCase();
    const u = this.db.users.find((x) => x.email === email);
    if (!u || u.password !== input.password) throw new ApiError(401, 'invalid_credentials', '邮箱或密码不正确');
    return this.auth(u);
  }

  async refresh() {
    await sleep(60);
    const u = this.current();
    if (u) return { accessToken: `mock.${u.id}.${Date.now()}`, user: this.toUser(u) };
    if (new URLSearchParams(location.search).get('demo') === '1') {
      const demo = this.user(DEMO_ID);
      if (demo) return this.auth(demo);
    }
    return null;
  }

  async logout() {
    await sleep(80);
    this.db.session = null;
    this.persist();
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
    console.info(`[mock] 重置密码链接: ${location.origin}/reset?token=${token}`);
  }

  async resetPassword(token: string, password: string) {
    await latency();
    const uid = this.db.resetTokens[token];
    const u = uid ? this.user(uid) : undefined;
    if (!u) throw new ApiError(400, 'invalid_token', '重置链接无效或已过期');
    if (password.length < 8) throw new ApiError(400, 'weak_password', '密码至少 8 位');
    u.password = password;
    delete this.db.resetTokens[token];
    this.persist();
  }

  async me() {
    await latency();
    return this.toUser(this.requireMe());
  }

  async updateMe(patch: Partial<Pick<User, 'displayName' | 'bio' | 'avatarUrl' | 'handle'>>) {
    await latency();
    const u = this.requireMe();
    if (patch.handle !== undefined) {
      const h = patch.handle.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(h)) throw new ApiError(400, 'invalid_handle', '用户名只能包含小写字母、数字和下划线，3–20 位');
      if (this.db.users.some((x) => x.handle === h && x.id !== u.id)) throw new ApiError(409, 'handle_taken', '该用户名已被占用');
      u.handle = h;
    }
    if (patch.displayName !== undefined) {
      const d = patch.displayName.trim();
      if (!d || d.length > 40) throw new ApiError(400, 'invalid_display_name', '显示名称需为 1–40 个字符');
      u.displayName = d;
    }
    if (patch.bio !== undefined) u.bio = patch.bio.slice(0, 280);
    if (patch.avatarUrl !== undefined) u.avatarUrl = patch.avatarUrl || undefined;
    this.persist();
    return this.toUser(u);
  }

  // ---------------- works ----------------

  async listWorks(input: { q?: string; cursor?: string } = {}) {
    await latency();
    const me = this.requireMe();
    const q = input.q?.trim().toLowerCase();
    const all = this.db.works
      .filter((w) => w.ownerId === me.id)
      .filter((w) => !q || [w.title, w.description, ...w.tags].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((w) => this.toWork(w));
    return this.page(all, input.cursor, 24);
  }

  async getWork(id: string) {
    await latency();
    return this.toWork(this.ownWork(id));
  }

  async createWork(input: { title: string; description?: string; tags?: string[] }) {
    await latency();
    const me = this.requireMe();
    const title = input.title.trim() || '未命名零件';
    const w = this.newWork(me, { title, description: input.description ?? '', tags: input.tags ?? [] });
    this.db.works.push(w);
    this.persist();
    return this.toWork(w);
  }

  async updateWork(id: string, patch: Partial<Pick<Work, 'title' | 'description' | 'tags' | 'visibility'>>) {
    await latency();
    const w = this.ownWork(id);
    if (patch.title !== undefined) {
      const t = patch.title.trim();
      if (!t) throw new ApiError(400, 'invalid_title', '标题不能为空');
      w.title = t.slice(0, 80);
    }
    if (patch.description !== undefined) w.description = patch.description;
    if (patch.tags !== undefined) w.tags = patch.tags;
    if (patch.visibility !== undefined) {
      w.visibility = patch.visibility;
      if (patch.visibility !== 'private') w.publishedAt ??= now();
    }
    w.updatedAt = now();
    this.persist();
    return this.toWork(w);
  }

  async deleteWork(id: string) {
    await latency();
    const w = this.ownWork(id);
    this.db.works = this.db.works.filter((x) => x !== w);
    delete this.db.comments[w.id];
    delete this.db.versions[w.id];
    this.persist();
  }

  async duplicateWork(id: string) {
    await latency();
    const me = this.requireMe();
    const src = this.ownWork(id);
    const copy = this.newWork(
      me,
      { title: `${src.title} 副本`, description: src.description, tags: [...src.tags], thumbUrl: src.thumbUrl, printer: src.printer, material: src.material, stats: src.stats, versionCount: src.versionCount },
      !!src.projectId?.startsWith('demo'),
    );
    this.db.works.push(copy);
    this.persist();
    return this.toWork(copy);
  }

  async listVersions(workId: string) {
    await latency();
    const w = this.ownWork(workId);
    return clone(this.db.versions[w.id] ?? []).reverse();
  }

  async saveVersion(workId: string, input: { script: string; params: unknown; spec: unknown; message: string; agentSessionId?: string | number; thumbnail?: Blob }) {
    await latency();
    const w = this.ownWork(workId);
    let thumbUrl: string | undefined;
    if (input.thumbnail) {
      thumbUrl = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(input.thumbnail!);
      });
    }
    const v: WorkVersion = {
      id: rid('v_'), workId: w.id, message: input.message, script: input.script, params: input.params, spec: input.spec,
      agentSessionId: input.agentSessionId, thumbUrl, createdAt: now(),
    };
    (this.db.versions[w.id] ??= []).push(v);
    w.versionCount += 1;
    if (thumbUrl) w.thumbUrl = thumbUrl;
    w.updatedAt = v.createdAt;
    this.persist();
    return clone(v);
  }

  async publishWork(id: string, input: { visibility: Visibility; description?: string; tags?: string[] }) {
    await latency();
    const w = this.ownWork(id);
    w.visibility = input.visibility;
    if (input.description !== undefined) w.description = input.description;
    if (input.tags !== undefined) w.tags = input.tags;
    if (input.visibility !== 'private') w.publishedAt ??= now();
    w.updatedAt = now();
    this.persist();
    return this.toWork(w);
  }

  // ---------------- community ----------------

  async listCommunity(input: { sort: 'new' | 'popular'; q?: string; tag?: string; cursor?: string }) {
    await latency();
    const q = input.q?.trim().toLowerCase();
    const score = (w: StoredWork) => {
      const ageDays = (Date.now() - Date.parse(w.publishedAt ?? w.createdAt)) / 86400000;
      return (w.baseLikes + w.likedBy.length + 3 * w.remixes + 2 * (w.baseFavorites + w.favoritedBy.length)) / Math.pow(ageDays + 2, 0.8);
    };
    const all = this.db.works
      .filter((w) => w.visibility === 'public')
      .filter((w) => !input.tag || w.tags.includes(input.tag))
      .filter((w) => !q || [w.title, w.description, ...w.tags, this.publicUser(w.ownerId).displayName].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) => (input.sort === 'popular' ? score(b) - score(a) : (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')));
    const pg = this.page(all, input.cursor, 12);
    return { items: pg.items.map((w) => this.toCommunity(w)), nextCursor: pg.nextCursor };
  }

  async getCommunityWork(id: string) {
    await latency();
    return this.toCommunity(this.visibleWork(id));
  }

  async like(id: string, on: boolean) {
    await latency();
    const me = this.requireMe();
    const w = this.visibleWork(id);
    w.likedBy = w.likedBy.filter((x) => x !== me.id);
    if (on) w.likedBy.push(me.id);
    this.persist();
    return { likes: w.baseLikes + w.likedBy.length, likedByMe: on };
  }

  async favorite(id: string, on: boolean) {
    await latency();
    const me = this.requireMe();
    const w = this.visibleWork(id);
    w.favoritedBy = w.favoritedBy.filter((x) => x !== me.id);
    if (on) w.favoritedBy.push(me.id);
    this.persist();
    return { favorites: w.baseFavorites + w.favoritedBy.length, favoritedByMe: on };
  }

  async listComments(id: string, cursor?: string) {
    await latency();
    const w = this.visibleWork(id);
    const all = [...(this.db.comments[w.id] ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return clone(this.page(all, cursor, 20));
  }

  async addComment(id: string, body: string) {
    await latency();
    const me = this.requireMe();
    const w = this.visibleWork(id);
    const text = body.trim();
    if (!text) throw new ApiError(400, 'empty_comment', '评论不能为空');
    if (text.length > 1000) throw new ApiError(400, 'comment_too_long', '评论最多 1000 字');
    const c: Comment = { id: rid('cm_'), author: pubOf(me), body: text, createdAt: now() };
    (this.db.comments[w.id] ??= []).push(c);
    this.persist();
    return clone(c);
  }

  async remix(id: string) {
    await latency();
    const me = this.requireMe();
    const src = this.visibleWork(id);
    // Mock: remixes get a demo-seeded workbench project so there's something to tweak.
    const w = this.newWork(
      me,
      {
        title: `${src.title}（Remix）`, description: src.description, tags: [...src.tags], thumbUrl: src.thumbUrl,
        printer: src.printer, material: src.material, stats: src.stats, versionCount: 1,
        remixOf: { id: src.id, title: src.title, owner: this.publicUser(src.ownerId) },
      },
      true,
    );
    this.db.works.push(w);
    src.remixes += 1;
    this.persist();
    return this.toWork(w);
  }

  async report(id: string, reason: string) {
    await latency();
    const w = this.visibleWork(id);
    if (!reason.trim()) throw new ApiError(400, 'empty_reason', '请填写举报原因');
    this.db.reports.push({ workId: w.id, userId: this.current()?.id ?? null, reason, at: now() });
    this.persist();
  }

  async listFavorites(cursor?: string) {
    await latency();
    const me = this.requireMe();
    const all = this.db.works.filter((w) => w.favoritedBy.includes(me.id) && w.visibility !== 'private');
    const pg = this.page(all, cursor, 24);
    return { items: pg.items.map((w) => this.toCommunity(w)), nextCursor: pg.nextCursor };
  }

  async userProfile(handle: string) {
    await latency();
    const u = this.db.users.find((x) => x.handle === handle.toLowerCase());
    if (!u) throw new ApiError(404, 'not_found', '用户不存在');
    const works = this.db.works
      .filter((w) => w.ownerId === u.id && w.visibility === 'public')
      .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
      .map((w) => this.toCommunity(w));
    return { user: { ...pubOf(u), bio: u.bio }, works };
  }
}

export const mockPlatform: PlatformApi = new MockPlatform();
