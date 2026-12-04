// Blackjack table: layout, state sync and drawing (dealer, shoe, felt print, hands and totals).
import type { RoomView } from '../shared/protocol.js';
import { total, isBlackjack, type BJResult } from '../shared/blackjack.js';
import { Scene, newCard, W, fmt, type CardObj, type P } from './scene';
import { PAL, mkCanvas } from './palette';
import { drawText, textWidth, textSprite } from './font';
import { avatar, cardBack, drawTowers } from './sprites';
import { encodeAvatar } from './avatars';
import { FELTS } from './table';
import { settings } from './settings';

// Opponents fill alternate sides so a half-full table still looks balanced; the 7th sits in the middle.
export const BJ_SLOTS: P[] = [[16, 336], [20, 262], [175, 262], [20, 196], [175, 196], [20, 130], [175, 130], [97, 236]].map(([x, y]) => ({ x, y }));
export const DEALER_AT: P = { x: 97, y: 38 }, SHOE: P = { x: 158, y: 62 }, TRAY: P = { x: 97, y: 61 };

export interface Tag { text: string; c: number; s: number }
export interface BJTable { dealer: CardObj[]; hands: CardObj[][][]; tags: Map<string, Tag>; active: number }
export const newBJTable = (): BJTable => ({ dealer: [], hands: Array.from({ length: 8 }, () => []), tags: new Map(), active: -1 });

export const TAGS: Record<BJResult, [string, number]> = { blackjack: ['BLACKJACK!', 10], win: ['WIN', 11], push: ['PUSH', 6], lose: ['LOSE', 8], bust: ['BUST', 8] };

export function bjBetPos(sc: Scene, seat: number): P {
  const k = sc.slot(seat), p = BJ_SLOTS[k];
  if (k === 0) return { x: 97, y: 291 };
  if (k === 7) return { x: p.x + 30, y: p.y + 8 };
  return { x: p.x < 97 ? p.x + 28 : p.x - 28, y: p.y + 23 };
}

export function dealerPos(i: number, n: number): P {
  const step = n > 1 ? Math.min(24, 48 / (n - 1)) : 0; // narrow enough to clear the top seats
  return { x: 97 + (i - (n - 1) / 2) * step, y: 96 };
}

export function handPos(sc: Scene, seat: number, h: number, hands: number, i: number, n: number): P & { s: number } {
  const k = sc.slot(seat), p = BJ_SLOTS[k];
  if (k === 0) {
    const cx = hands > 1 ? (h ? 142 : 60) : 105;
    const step = Math.min(hands > 1 ? 13 : 20, (hands > 1 ? 44 : 110) / Math.max(1, n - 1));
    return { x: cx + (i - (n - 1) / 2) * step, y: 336, s: 2 };
  }
  const step = Math.min(9, 36 / Math.max(1, n - 1)), dy = hands > 1 ? (h ? 9 : -13) : -4;
  if (k === 7) return { x: p.x + (i - (n - 1) / 2) * step, y: p.y - 26 + (hands > 1 ? (h ? 0 : -22) : 0), s: 1 };
  const dir = p.x < 97 ? 1 : -1;
  // Right-hand seats grow leftwards but keep card order left to right.
  return { x: p.x + dir * 19 + (dir > 0 ? i : i - (n - 1)) * step, y: p.y + dy, s: 1 };
}

const faceUp = (c: number, at: P & { s?: number }, s: number, b = 0) => {
  const o = newCard(c, at, s, b);
  o.face = c >= 0;
  return o;
};

/** Snap the blackjack table to the authoritative state. */
export function bjSync(sc: Scene, s: RoomView) {
  const b = s.bj!, t = sc.bj;
  t.dealer = b.dealer.map((c, i) => faceUp(c, dealerPos(i, b.dealer.length), 2));
  t.hands = b.seats.map((p, seat) => (p?.hands ?? []).map((h, j) => h.cards.map((c, i) => {
    const at = handPos(sc, seat, j, p!.hands.length, i, h.cards.length);
    return faceUp(c, at, at.s);
  })));
  t.active = !b.done && b.phase === 'play' ? b.active : -1;
  t.tags.clear();
  for (const r of b.results) t.tags.set(`${r.seat}:${r.hand}`, { text: TAGS[r.result][0], c: TAGS[r.result][1], s: 1 });
}

const DEALER_FACE = encodeAvatar({ skin: 1, style: 1, hair: 0, shirt: 0, extra: 3 });

/** Text following an arc. Letters stay upright so the pixel font remains crisp. */
function arcText(ctx: CanvasRenderingContext2D, str: string, cy: number, r: number, c: number) {
  const adv = 4, x0 = 97 - (adv * str.length) / 2;
  [...str].forEach((ch, i) => {
    if (ch === ' ') return;
    const x = x0 + i * adv, mid = x + 1.5 - 97;
    ctx.drawImage(textSprite(ch, c), Math.round(x), Math.round(cy + Math.sqrt(r * r - mid * mid)) - 3);
  });
}

// The felt print only changes with the felt colour, so it is rendered once.
let print: HTMLCanvasElement | null = null, printFelt = -1;
function feltPrint(): HTMLCanvasElement {
  if (print && printFelt === settings.felt) return print;
  printFelt = settings.felt;
  print = mkCanvas(W, 230);
  const x = print.getContext('2d')!;
  x.imageSmoothingEnabled = false;
  const hi = FELTS[settings.felt]?.c[1] ?? 17;
  arcText(x, 'BLACKJACK PAYS 3 TO 2', 52, 108, 10);
  arcText(x, 'DEALER STANDS ON 17', 52, 119, 7);
  x.fillStyle = PAL[hi];
  for (const r of [101, 126]) for (let a = 0.9; a < Math.PI - 0.9; a += 2.5 / r) x.fillRect(Math.round(97 + Math.cos(a) * r), Math.round(52 + Math.sin(a) * r), 1, 1);
  return print;
}

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, edge: number) {
  ctx.fillStyle = PAL[edge];
  ctx.fillRect(x - 1, y, w + 2, h);
  ctx.fillRect(x, y - 1, w, h + 2);
  ctx.fillStyle = PAL[0];
  ctx.fillRect(x, y, w, h);
}
function badge(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, c: number, edge = 5, scale = 1) {
  const w = textWidth(text) + 5;
  ctx.save();
  ctx.translate(Math.round(Math.max(w / 2 + 2, Math.min(W - w / 2 - 2, x))), Math.round(y));
  ctx.scale(scale, scale);
  box(ctx, -Math.round(w / 2), -4, w, 9, edge);
  drawText(ctx, text, 0, -2, c, 'c');
  ctx.restore();
}

/** Total of the face-up cards, so the number climbs as cards turn over. */
function totalText(cards: CardObj[], split: boolean): [string, number] {
  const up = cards.filter((o) => o.face).map((o) => o.c);
  const t = total(up);
  if (isBlackjack({ cards: up, split })) return ['BJ', 10];
  if (t.n > 21) return [String(t.n), 8];
  return [t.soft && t.n < 21 ? `${t.n - 10}/${t.n}` : String(t.n), t.n === 21 ? 11 : 7];
}

/** Felt print, betting circles, dealer, chip tray, shoe and discard pile. */
export function drawBJTable(sc: Scene, ctx: CanvasRenderingContext2D) {
  const s = sc.s!;
  ctx.drawImage(feltPrint(), 0, 0);
  s.seats.forEach((sv, i) => {
    if (!sv) return;
    const b = bjBetPos(sc, i), mine = sc.slot(i) === 0, turn = s.bj && !s.bj.done && s.bj.toAct === i;
    ctx.fillStyle = PAL[turn ? 10 : mine ? 9 : 6];
    for (let k = 0; k < 20; k++) {
      const a = (k / 20) * Math.PI * 2 + (turn ? sc.t : 0);
      ctx.fillRect(Math.round(b.x + Math.cos(a) * 9), Math.round(b.y - 1 + Math.sin(a) * 7), 1, 1);
    }
  });
  // chip tray
  box(ctx, TRAY.x - 30, TRAY.y - 5, 60, 10, 9);
  [8, 11, 12, 10, 13, 14, 7].forEach((c, i) => {
    for (let j = 0; j < 7; j++) { ctx.fillStyle = PAL[j % 2 ? c : 5]; ctx.fillRect(TRAY.x - 27 + i * 8, TRAY.y - 4 + j, 6, 1); }
  });
  ctx.drawImage(avatar(DEALER_FACE, Math.sin(sc.t * 0.9) > 0.985), DEALER_AT.x - 8, DEALER_AT.y - 8);
  ctx.fillStyle = PAL[8]; // bow tie
  ctx.fillRect(DEALER_AT.x - 3, DEALER_AT.y + 4, 2, 3); ctx.fillRect(DEALER_AT.x + 1, DEALER_AT.y + 4, 2, 3); ctx.fillRect(DEALER_AT.x - 1, DEALER_AT.y + 5, 2, 1);
  drawText(ctx, 'DEALER', DEALER_AT.x, DEALER_AT.y + 11, 10, 'c', 1, 0);
  // shoe (top right) and discard pile (top left)
  box(ctx, SHOE.x - 9, SHOE.y - 9, 19, 19, 4);
  const back = cardBack(11, true);
  for (let k = 2; k >= 0; k--) ctx.drawImage(back, SHOE.x - 4 - k, SHOE.y - 6 - k);
  for (let k = 0; k < 4; k++) ctx.drawImage(back, 33 - (k % 2), SHOE.y - 6 - k);
}

/** Totals, result stickers and the marker over the hand being played. */
export function drawBJOverlay(sc: Scene, ctx: CanvasRenderingContext2D) {
  const t = sc.bj, s = sc.s!;
  const d = t.dealer.filter((o) => o.face);
  if (d.length) {
    const [text, c] = totalText(t.dealer, false);
    badge(ctx, d.length > 1 && total(d.map((o) => o.c)).n > 21 ? 'BUST ' + text : text, 97, 123, c, c === 8 ? 8 : 9);
  }
  t.hands.forEach((hands, seat) => hands.forEach((cards, j) => {
    if (!cards.length) return;
    const me = sc.slot(seat) === 0, split = hands.length > 1;
    const xs = cards.map((o) => o.x), cx = (Math.min(...xs) + Math.max(...xs)) / 2, y = cards[0].y;
    const live = !!s.bj && !s.bj.done && s.bj.toAct === seat && t.active === j;
    const [text, c] = totalText(cards, split);
    badge(ctx, text, cx, me ? y - 27 : y + 13, c, live ? 10 : 5);
    if (live) {
      const ay = (me ? y - 38 : y - 17) + Math.round(Math.sin(sc.t * 7) * 1.5);
      ctx.fillStyle = PAL[10];
      ctx.fillRect(cx - 3, ay, 7, 1); ctx.fillRect(cx - 2, ay + 1, 5, 1); ctx.fillRect(cx - 1, ay + 2, 3, 1); ctx.fillRect(cx, ay + 3, 1, 1);
    }
    const tag = t.tags.get(`${seat}:${j}`);
    if (tag) badge(ctx, tag.text, cx, y + (me ? 0 : 1), tag.c, tag.c, tag.s * (me ? 2 : 1));
  }));
  // bet amounts under their chips
  sc.fx.forEach((f, i) => {
    if (f.bet.n <= 0 || !s.seats[i]) return;
    const b = bjBetPos(sc, i);
    drawTowers(ctx, b.x - 3, b.y + f.bounce, f.bet.n, 1, 6);
    drawText(ctx, fmt(f.bet.n), b.x, b.y + 5, 7, 'c', 1, 0);
  });
}
