import type { Session } from "./types";

/** Kartlar arasında bırakılacak en az boşluk (px). */
export const CARD_GAP = 32;
export const CARD_W = 416;
export const CARD_H = 256;
export const MIN_W = 320;
export const MIN_H = 192;
/** Varsayılan ızgara adımı (tuvaldeki nokta aralığı). */
export const GRID_STEP = 32;

/** Tuval kenarlarında bırakılacak dış boşluk (~1 cm ≈ 38 px @96dpi). */
export const CARD_MARGIN = 38;

/**
 * Bir değeri ızgara çizgisine yuvarlar. Izgara, `origin` noktasından
 * başlayıp `step` aralıklarla devam eder (tuvaldeki noktalarla aynı).
 */
export function snapToGrid(value: number, step = GRID_STEP, origin = CARD_MARGIN): number {
  if (!(step > 1)) return value;
  return origin + Math.round((value - origin) / step) * step;
}

/** Ölçüyü ızgara adımının katına yuvarlar (en az `min`). */
export function snapDimension(size: number, step = GRID_STEP, min = 0): number {
  if (!(step > 1)) return Math.max(min, size);
  const nearest = Math.round(size / step) * step;
  return Math.max(Math.ceil(min / step) * step, nearest);
}

/**
 * Boyutlandırmada sağ/alt kenarı ızgaraya hizalar.
 * `origin` kartın sol/üst kenarıdır; dönen değer her zaman `min`den küçük olmaz.
 */
export function snapSize(
  origin: number,
  size: number,
  step = GRID_STEP,
  min = 0,
): number {
  if (!(step > 1)) return Math.max(min, size);
  const snapped = snapToGrid(origin + size, step) - origin;
  if (snapped >= min) return snapped;
  // Minimumun altına düşerse ızgara adımlarının en küçük uygun katı.
  return Math.ceil(min / step) * step;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** İçeriğin sınırları (min/max). */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function contentBounds(sessions: Session[]): Bounds {
  if (sessions.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return sessions.reduce<Bounds>(
    (acc, session) => ({
      minX: Math.min(acc.minX, session.x),
      minY: Math.min(acc.minY, session.y),
      maxX: Math.max(acc.maxX, session.x + session.w),
      maxY: Math.max(acc.maxY, session.y + session.h),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );
}

/** İki dikdörtgen (boşluk payıyla) kesişiyor mu? */
export function overlaps(a: Rect, b: Rect, gap = CARD_GAP): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  );
}

/**
 * Sayfa yerleşimi: kart koordinatları doğrudan ekran koordinatıdır.
 * Tuval en az görünür alan kadar; içerik sığmıyorsa büyür ve kaydırılır.
 */
export interface PageLayout {
  width: number;
  height: number;
}

export function pageLayout(
  sessions: Session[],
  viewport: { width: number; height: number },
  pad = CARD_MARGIN,
): PageLayout {
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  if (sessions.length === 0) {
    return { width: vw, height: vh };
  }
  const bounds = contentBounds(sessions);
  return {
    width: Math.max(vw, bounds.maxX + pad),
    height: Math.max(vh, bounds.maxY + pad),
  };
}

/**
 * Kartın tuval içinde kalabileceği koordinat aralığı.
 * Tuval kenarında `pad` kadar dış boşluk bırakılır.
 */
export function cardBounds(
  canvas: { width: number; height: number },
  size: { w: number; h: number },
  pad = CARD_MARGIN,
): Bounds {
  const minX = pad;
  const minY = pad;
  return {
    minX,
    minY,
    maxX: Math.max(minX, canvas.width - pad - size.w),
    maxY: Math.max(minY, canvas.height - pad - size.h),
  };
}

/**
 * Kartı ızgaraya oturtup sınırların içinde tutar. Sınır sonu ızgara çizgisine
 * denk gelmiyorsa bir adım içeri kaydırır (kart kenarı ızgarada kalır).
 */
export function snapIntoBounds<T extends Rect>(
  rect: T,
  bounds: Bounds,
  step = GRID_STEP,
  pad = CARD_MARGIN,
): T {
  const gridX = (value: number) => pad + Math.round((value - pad) / step) * step;
  const gridY = (value: number) => pad + Math.round((value - pad) / step) * step;
  const floorX = (value: number) => pad + Math.floor((value - pad) / step) * step;
  const floorY = (value: number) => pad + Math.floor((value - pad) / step) * step;

  let x = Math.min(Math.max(rect.x, bounds.minX), bounds.maxX);
  let y = Math.min(Math.max(rect.y, bounds.minY), bounds.maxY);
  x = gridX(x);
  y = gridY(y);
  if (x > bounds.maxX) x = Math.max(bounds.minX, floorX(bounds.maxX));
  if (y > bounds.maxY) y = Math.max(bounds.minY, floorY(bounds.maxY));
  return { ...rect, x, y };
}

/** Dikdörtgeni verilen aralığa sıkıştırır. */
export function clampRect<T extends Rect>(rect: T, bounds: Bounds): T {
  return {
    ...rect,
    x: Math.min(Math.max(rect.x, bounds.minX), bounds.maxX),
    y: Math.min(Math.max(rect.y, bounds.minY), bounds.maxY),
  };
}

/**
 * Yatay taşmaları onarır: görünür genişliğe sığmayan kartları ilk boş
 * ızgara hücresine taşır. Böylece panoda yatay kaydırma hiç oluşmaz.
 */
export function repairOverflow(
  sessions: Session[],
  maxWidth: number,
  pad = CARD_MARGIN,
): Session[] {
  const limit = Math.max(1, maxWidth);
  const placed: Session[] = [];
  const out: Session[] = [];

  for (const session of sessions) {
    const fits = session.x >= pad && session.x + session.w <= limit - pad;
    if (fits) {
      placed.push(session);
      out.push(session);
      continue;
    }
    const spot = findFreeSpot(placed, session.w, session.h);
    const fixed = { ...session, x: Math.max(pad, spot.x), y: Math.max(pad, spot.y) };
    placed.push(fixed);
    out.push(fixed);
  }

  return out;
}

/**
 * Kartları okuma sırasına göre (yukarıdan aşağı, soldan sağa) yeniden dizer:
 * satır satır, sütunlar ızgaraya hizalı. `maxWidth` içinde kaç sütun
 * sığacağı otomatik hesaplanır; satır yüksekliği o satırdaki en yüksek karttır.
 */
export function tidyLayout(
  sessions: Session[],
  maxWidth: number,
  step = GRID_STEP,
  pad = CARD_MARGIN,
  gap = CARD_GAP,
): Session[] {
  if (sessions.length === 0) return sessions;

  const ordered = [...sessions].sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const limit = Math.max(pad * 2 + MIN_W, maxWidth);
  const widest = ordered.reduce((acc, item) => Math.max(acc, item.w), MIN_W);
  const columns = Math.max(
    1,
    Math.min(ordered.length, Math.floor((limit - pad * 2 + gap) / (widest + gap))),
  );

  const out: Session[] = [];
  let rowY = pad;
  let index = 0;

  while (index < ordered.length) {
    const row = ordered.slice(index, index + columns);
    const rowH = row.reduce((acc, item) => Math.max(acc, item.h), MIN_H);
    let x = pad;
    for (const session of row) {
      out.push({ ...session, x: snapToGrid(x, step, pad), y: snapToGrid(rowY, step, pad) });
      x += session.w + gap;
    }
    rowY += rowH + gap;
    index += columns;
  }

  return out;
}

/**
 * Tüm yerleşimi ızgaraya oturtur: boyutlar adımın katı, konumlar ızgara
 * çizgisinde; ızgara hizalaması sonrası çakışan kartlar boş hücreye taşınır.
 */
export function alignLayout(
  sessions: Session[],
  step = GRID_STEP,
  pad = CARD_MARGIN,
  gap = CARD_GAP,
): Session[] {
  const sized = sessions.map((session) => ({
    ...session,
    w: snapDimension(session.w, step, MIN_W),
    h: snapDimension(session.h, step, MIN_H),
    x: snapToGrid(session.x, step, pad),
    y: snapToGrid(session.y, step, pad),
  }));

  const placed: Session[] = [];
  const out: Session[] = [];
  for (const session of sized) {
    if (!collides(session, placed, undefined, gap)) {
      placed.push(session);
      out.push(session);
      continue;
    }
    const spot = findFreeSpot(placed, session.w, session.h);
    const fixed = {
      ...session,
      x: pad + Math.round((spot.x - pad) / step) * step,
      y: pad + Math.round((spot.y - pad) / step) * step,
    };
    placed.push(fixed);
    out.push(fixed);
  }
  return out;
}

/**
 * Kartları sol-üst köşeye yaslar ve ızgaraya hizalar: en küçük koordinat
 * `pad` olacak şekilde grubu kaydırır, sonra her kartı ızgara çizgisine oturtur.
 */
export function rebaseToTopLeft(
  sessions: Session[],
  pad = CARD_MARGIN,
  step = GRID_STEP,
): Session[] {
  if (sessions.length === 0) return sessions;
  const bounds = contentBounds(sessions);
  const dx = bounds.minX < pad ? pad - bounds.minX : 0;
  const dy = bounds.minY < pad ? pad - bounds.minY : 0;
  return sessions.map((session) => ({
    ...session,
    x: snapToGrid(session.x + dx, step, pad),
    y: snapToGrid(session.y + dy, step, pad),
  }));
}

export type ArrowDirection = "left" | "right" | "up" | "down";

/**
 * Verilen karttan ok yönündeki en yakın komşuyu bulur. Kart merkezleri
 * karşılaştırılır; yan eksendeki sapma iki kat cezalandırılır, böylece
 * aynı satırdaki/sütundaki komşu çaprazdakine tercih edilir.
 */
export function neighborInDirection(
  sessions: Session[],
  currentId: string,
  direction: ArrowDirection,
): Session | null {
  const current = sessions.find((session) => session.id === currentId);
  if (!current) return null;
  const cx = current.x + current.w / 2;
  const cy = current.y + current.h / 2;

  let best: Session | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const session of sessions) {
    if (session.id === currentId) continue;
    const dx = session.x + session.w / 2 - cx;
    const dy = session.y + session.h / 2 - cy;

    let along: number;
    let across: number;
    if (direction === "right") {
      if (dx <= 1) continue;
      along = dx;
      across = Math.abs(dy);
    } else if (direction === "left") {
      if (dx >= -1) continue;
      along = -dx;
      across = Math.abs(dy);
    } else if (direction === "down") {
      if (dy <= 1) continue;
      along = dy;
      across = Math.abs(dx);
    } else {
      if (dy >= -1) continue;
      along = -dy;
      across = Math.abs(dx);
    }

    const score = along + across * 2;
    if (score < bestScore) {
      bestScore = score;
      best = session;
    }
  }

  return best;
}

/** Okuma sırasına göre ilk kart (en üst, en sol). */
export function firstInReadingOrder(sessions: Session[]): Session | null {
  if (sessions.length === 0) return null;
  return sessions.reduce((best, session) =>
    session.y < best.y || (session.y === best.y && session.x < best.x) ? session : best,
  );
}

export function collides(
  rect: Rect,
  sessions: Session[],
  ignoreId?: string,
  gap = CARD_GAP,
): boolean {
  return sessions.some(
    (session) => session.id !== ignoreId && overlaps(rect, session, gap),
  );
}

/**
 * Yeni bir kart için boş yer arar: önce hizalı ızgara hücreleri,
 * olmazsa ince tarama. Hiçbir zaman mevcut kartlarla kesişmez.
 */
export function findFreeSpot(
  sessions: Session[],
  w = CARD_W,
  h = CARD_H,
  ignoreId?: string,
): { x: number; y: number } {
  const colStep = Math.max(CARD_W, w) + CARD_GAP;
  const rowStep = Math.max(CARD_H, h) + CARD_GAP;

  for (let row = 0; row < 80; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const rect = { x: CARD_MARGIN + col * colStep, y: CARD_MARGIN + row * rowStep, w, h };
      if (!collides(rect, sessions, ignoreId)) return { x: rect.x, y: rect.y };
    }
  }

  return nearestFreeSpot(sessions, { x: CARD_MARGIN, y: CARD_MARGIN, w, h }, ignoreId);
}

/**
 * Verilen konuma en yakın, çakışmayan konumu bulur.
 *
 * 1. Hedef boşsa ve sınırlar içindeyse doğrudan kullanılır.
 * 2. Hedef çevresinde halka halka aranır.
 * 3. Tüm pano ızgara gibi taranır (sınırlar içinde).
 * 4. Yer kalmadıysa yatayda sınırlar içinde kalıp dikeyde aşağı doğru
 *    büyümeye izin verilir; böylece kart asla komşusunun üstüne binmez.
 */
export function nearestFreeSpot(
  sessions: Session[],
  rect: Rect,
  ignoreId?: string,
  gap = CARD_GAP,
  bounds?: Bounds,
  step = 16,
): { x: number; y: number } {
  const free = (candidate: Rect) => !collides(candidate, sessions, ignoreId, gap);
  const inX = (x: number) => !bounds || (x >= bounds.minX - 0.5 && x <= bounds.maxX + 0.5);
  const inBounds = (candidate: Rect) =>
    !bounds ||
    (candidate.x >= bounds.minX - 0.5 &&
      candidate.y >= bounds.minY - 0.5 &&
      candidate.x <= bounds.maxX + 0.5 &&
      candidate.y <= bounds.maxY + 0.5);

  if (free(rect) && inBounds(rect)) return { x: rect.x, y: rect.y };

  // 1) Hedefin çevresinde halka halka ara.
  for (let radius = step; radius <= 720; radius += step) {
    for (let dy = -radius; dy <= radius; dy += step) {
      for (let dx = -radius; dx <= radius; dx += step) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const candidate = { x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h };
        if (inBounds(candidate) && free(candidate)) return { x: candidate.x, y: candidate.y };
      }
    }
  }

  const minX = bounds ? bounds.minX : Math.min(rect.x, CARD_MARGIN);
  const maxX = bounds ? bounds.maxX : rect.x + 1400;
  const minY = bounds ? bounds.minY : CARD_MARGIN;
  const maxY = bounds ? bounds.maxY : rect.y + 2400;

  // 2) Pano ızgarasını tara, hedefe en yakın boş hücreyi seç.
  let best: { x: number; y: number } | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let y = minY; y <= maxY; y += step) {
    for (let x = minX; x <= maxX; x += step) {
      if (!free({ x, y, w: rect.w, h: rect.h })) continue;
      const dist = (x - rect.x) ** 2 + (y - rect.y) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = { x, y };
      }
    }
  }
  if (best) return best;

  // 3) Yatayda sınır içinde kal, dikeyde aşağı doğru genişle.
  const xs: number[] = [];
  for (let x = minX; x <= maxX; x += step) xs.push(x);
  const bottom = sessions.reduce((acc, item) => Math.max(acc, item.y + item.h), minY);
  for (let y = minY; y <= bottom + 2400; y += step) {
    for (const x of xs) {
      if (free({ x, y, w: rect.w, h: rect.h })) return { x, y };
    }
  }

  // 4) Son çare: sınır içinde kırp (çakışma kaçınılmaz).
  return bounds
    ? {
        x: Math.min(Math.max(rect.x, bounds.minX), bounds.maxX),
        y: Math.min(Math.max(rect.y, bounds.minY), bounds.maxY),
      }
    : { x: rect.x, y: rect.y };
}

/**
 * Kaydedilmiş yerleşimi onarır: gerçekten kesişen kartları en yakın boş
 * konuma taşır. Sadece görsel çakışma varsa dokunur, sıkı yerleşimleri korur.
 */
export function normalizeLayout(sessions: Session[]): Session[] {
  const placed: Session[] = [];
  const out: Session[] = [];

  for (const session of sessions) {
    if (collides(session, placed, undefined, 2)) {
      const spot = nearestFreeSpot(placed, session, undefined, 2);
      const moved = { ...session, x: spot.x, y: spot.y };
      placed.push(moved);
      out.push(moved);
    } else {
      placed.push(session);
      out.push(session);
    }
  }

  return out;
}

/**
 * Boyutlandırma sınırları: kart komşusunun içine giremesin.
 */
export function resizeLimits(
  session: Session,
  sessions: Session[],
): { maxW: number; maxH: number } {
  let maxW = Number.POSITIVE_INFINITY;
  let maxH = Number.POSITIVE_INFINITY;

  for (const other of sessions) {
    if (other.id === session.id) continue;

    // Sağdaki komşu → genişliği sınırla
    if (other.x >= session.x + session.w) {
      const vertical =
        session.y < other.y + other.h + CARD_GAP &&
        session.y + session.h + CARD_GAP > other.y;
      if (vertical) maxW = Math.min(maxW, other.x - CARD_GAP - session.x);
    }

    // Alttaki komşu → yüksekliği sınırla
    if (other.y >= session.y + session.h) {
      const horizontal =
        session.x < other.x + other.w + CARD_GAP &&
        session.x + session.w + CARD_GAP > other.x;
      if (horizontal) maxH = Math.min(maxH, other.y - CARD_GAP - session.y);
    }
  }

  return {
    maxW: Math.max(session.w, Math.min(maxW, 4000)),
    maxH: Math.max(session.h, Math.min(maxH, 4000)),
  };
}

/** Şirket portalındaki 5 ekip kutusunun sabit yerleşimi. */
export type CompanyRole = "ceo" | "po" | "dev" | "reviewer" | "tester";

export type CompanyRects = Record<CompanyRole, Rect>;

/**
 * Şirket portalı kartlarını ekrana sığdırır. Kullanıcı bu kartları
 * taşıyamaz/boyutlandıramaz; yerleşim yalnızca pencere boyutuna göre değişir.
 *
 * 3 sütun: CEO iki sütun, PO sağ üst; alt sırada yazılım, review, test.
 * 2 sütun: CEO tam genişlik; PO+dev, review+test.
 * 1 sütun: alt alta beş kart.
 */
export function companyLayout(
  viewport: { width: number; height: number },
  pad = CARD_MARGIN,
  gap = CARD_GAP,
): CompanyRects {
  const width = Math.max(320, viewport.width || 1480);
  const height = Math.max(320, viewport.height || 800);
  const innerW = Math.max(240, width - pad * 2);

  if (innerW >= 3 * 320 + gap * 2) {
    const colW = (innerW - gap * 2) / 3;
    const rowH = Math.max(196, (height - pad * 2 - gap) / 2);
    return {
      ceo: { x: pad, y: pad, w: colW * 2 + gap, h: rowH },
      po: { x: pad + (colW + gap) * 2, y: pad, w: colW, h: rowH },
      dev: { x: pad, y: pad + rowH + gap, w: colW, h: rowH },
      reviewer: { x: pad + colW + gap, y: pad + rowH + gap, w: colW, h: rowH },
      tester: { x: pad + (colW + gap) * 2, y: pad + rowH + gap, w: colW, h: rowH },
    };
  }

  if (innerW >= 2 * 320 + gap) {
    const colW = (innerW - gap) / 2;
    const rowH = Math.max(184, (height - pad * 2 - gap * 2) / 3);
    return {
      ceo: { x: pad, y: pad, w: colW * 2 + gap, h: rowH },
      po: { x: pad, y: pad + rowH + gap, w: colW, h: rowH },
      dev: { x: pad + colW + gap, y: pad + rowH + gap, w: colW, h: rowH },
      reviewer: { x: pad, y: pad + (rowH + gap) * 2, w: colW, h: rowH },
      tester: { x: pad + colW + gap, y: pad + (rowH + gap) * 2, w: colW, h: rowH },
    };
  }

  const rowH = Math.max(184, (height - pad * 2 - gap * 4) / 5);
  return {
    ceo: { x: pad, y: pad, w: innerW, h: rowH },
    po: { x: pad, y: pad + rowH + gap, w: innerW, h: rowH },
    dev: { x: pad, y: pad + (rowH + gap) * 2, w: innerW, h: rowH },
    reviewer: { x: pad, y: pad + (rowH + gap) * 3, w: innerW, h: rowH },
    tester: { x: pad, y: pad + (rowH + gap) * 4, w: innerW, h: rowH },
  };
}
