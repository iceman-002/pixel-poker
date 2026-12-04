// Blackjack: pure, server-authoritative engine. Everyone plays against the dealer (the house).
// Bets go around, two cards each, then each player acts in turn. Dealer stands on all 17s, blackjack pays 3:2.
import { type Card, HIDDEN, rankOf, shuffle, rng, makeDeck } from './cards.js';
import type { Rules } from './rules.js';

export const SHOE_DECKS = 6;
export interface BJHand { cards: Card[]; bet: number; done: boolean; doubled: boolean; split: boolean }
export interface BJP { id: string; name: string; stack: number; hands: BJHand[]; out: boolean; net: number }
export type BJAction =
  | { type: 'bet'; amount: number } | { type: 'sitout' }
  | { type: 'hit' } | { type: 'stand' } | { type: 'double' } | { type: 'split' };
export type BJResult = 'blackjack' | 'win' | 'push' | 'lose' | 'bust';
export interface BJPay { seat: number; hand: number; result: BJResult; amount: number }
export type BJEv =
  | { t: 'bjstart' }
  | { t: 'bjbet'; seat: number; amount: number }
  | { t: 'bjsit'; seat: number }
  | { t: 'bjdeal'; seats: { seat: number; cards: Card[] }[]; up: Card }
  | { t: 'bjcard'; seat: number; hand: number; card: Card; doubled: boolean; amount: number }
  | { t: 'bjstand'; seat: number; hand: number }
  | { t: 'bjsplit'; seat: number; amount: number }
  | { t: 'bjreveal'; cards: Card[] }
  | { t: 'bjdraw'; card: Card }
  | { t: 'bjpay'; results: BJPay[]; dealer: number };
export interface BJ {
  rules: Rules; seats: (BJP | null)[]; starter: number; toAct: number; active: number; phase: 'bet' | 'play' | 'done';
  dealer: Card[]; deck: Card[]; results: BJPay[]; done: boolean; events: BJEv[];
}
export interface BJLegal { phase: 'bet' | 'play'; min: number; max: number; double: boolean; split: boolean; hand: number; total: number }

const value = (c: Card) => (rankOf(c) === 14 ? 11 : Math.min(10, rankOf(c)));
export function total(cards: Card[]): { n: number; soft: boolean } {
  let n = 0, aces = 0;
  for (const c of cards) { if (c < 0) continue; n += value(c); if (rankOf(c) === 14) aces++; }
  while (n > 21 && aces) { n -= 10; aces--; }
  return { n, soft: aces > 0 };
}
export const isBlackjack = (h: { cards: Card[]; split: boolean }) => !h.split && h.cards.length === 2 && total(h.cards).n === 21;

export function startBJ(rules: Rules, seatsIn: ({ id: string; name: string; stack: number } | null)[], starter: number, opts: { seed?: number; deck?: Card[] } = {}): BJ {
  const seats = seatsIn.map((s) => (s && s.stack > 0 ? { id: s.id, name: s.name, stack: s.stack, hands: [], out: false, net: 0 } as BJP : null));
  if (!seats.some(Boolean)) throw new Error('need a player');
  const shoe: Card[] = [];
  for (let i = 0; i < SHOE_DECKS; i++) shoe.push(...makeDeck(2, false));
  const b: BJ = {
    rules, seats, starter, toAct: -1, active: 0, phase: 'bet', dealer: [], results: [], done: false, events: [{ t: 'bjstart' }],
    deck: opts.deck ? [...opts.deck] : shuffle(shoe, rng(opts.seed ?? Date.now())),
  };
  if (!seats[b.starter]) b.starter = next(b, starter, () => true);
  b.toAct = b.starter;
  return b;
}

function next(b: BJ, from: number, pred: (p: BJP) => boolean): number {
  const n = b.seats.length;
  for (let k = 1; k <= n; k++) { const i = (from + k) % n, p = b.seats[i]; if (p && pred(p)) return i; }
  return -1;
}
/** Seats in playing order, starting with the starter. */
const order = (b: BJ) => b.seats.map((_, k) => (b.starter + k) % b.seats.length).filter((i) => b.seats[i]);
const draw = (b: BJ) => b.deck.shift()!;

export function bjLegal(b: BJ, seat: number): BJLegal | null {
  const p = b.seats[seat];
  if (!p || b.done || b.toAct !== seat) return null;
  if (b.phase === 'bet') return { phase: 'bet', min: Math.min(b.rules.bb, p.stack), max: p.stack, double: false, split: false, hand: 0, total: 0 };
  const h = p.hands[b.active], two = h.cards.length === 2, afford = p.stack >= h.bet;
  return {
    phase: 'play', min: 0, max: 0, hand: b.active, total: total(h.cards).n,
    double: two && afford, split: two && afford && p.hands.length === 1 && rankOf(h.cards[0]) === rankOf(h.cards[1]),
  };
}

function deal(b: BJ) {
  const playing = order(b).filter((i) => b.seats[i]!.hands.length);
  if (!playing.length) { b.done = true; b.phase = 'done'; b.toAct = -1; b.events.push({ t: 'bjpay', results: [], dealer: 0 }); return; }
  for (let k = 0; k < 2; k++) {
    for (const i of playing) b.seats[i]!.hands[0].cards.push(draw(b));
    b.dealer.push(draw(b));
  }
  b.events.push({ t: 'bjdeal', seats: playing.map((i) => ({ seat: i, cards: [...b.seats[i]!.hands[0].cards] })), up: b.dealer[0] });
  b.phase = 'play';
  for (const i of playing) { const h = b.seats[i]!.hands[0]; if (isBlackjack(h)) h.done = true; }
  // Dealer peeks: with a blackjack nobody gets to act.
  if (total(b.dealer).n === 21) for (const i of playing) b.seats[i]!.hands[0].done = true;
  advance(b);
}

/** Move to the next unfinished hand, or let the dealer play. */
function advance(b: BJ) {
  for (const i of order(b)) {
    const j = b.seats[i]!.hands.findIndex((h) => !h.done);
    if (j >= 0) { b.toAct = i; b.active = j; return; }
  }
  settle(b);
}

function settle(b: BJ) {
  b.toAct = -1;
  const all = order(b).flatMap((i) => b.seats[i]!.hands.map((h, j) => ({ i, j, h })));
  const dealerBJ = b.dealer.length === 2 && total(b.dealer).n === 21;
  b.events.push({ t: 'bjreveal', cards: [...b.dealer] });
  if (all.some(({ h }) => total(h.cards).n <= 21 && !isBlackjack(h)) && !dealerBJ) {
    while (total(b.dealer).n < 17) { const c = draw(b); b.dealer.push(c); b.events.push({ t: 'bjdraw', card: c }); }
  }
  const d = total(b.dealer).n;
  b.results = all.map(({ i, j, h }) => {
    const n = total(h.cards).n, nat = isBlackjack(h);
    let result: BJResult;
    if (n > 21) result = 'bust';
    else if (dealerBJ) result = nat ? 'push' : 'lose';
    else if (nat) result = 'blackjack';
    else if (d > 21 || n > d) result = 'win';
    else result = n === d ? 'push' : 'lose';
    const amount = result === 'blackjack' ? h.bet + Math.floor(h.bet * 1.5) : result === 'win' ? h.bet * 2 : result === 'push' ? h.bet : 0;
    const p = b.seats[i]!;
    p.stack += amount;
    p.net += amount - h.bet;
    return { seat: i, hand: j, result, amount };
  });
  b.events.push({ t: 'bjpay', results: b.results, dealer: d });
  b.done = true;
  b.phase = 'done';
}

export function applyBJ(b0: BJ, seat: number, a: BJAction): BJ {
  const L = bjLegal(b0, seat);
  if (!L) throw new Error('not your turn');
  const b = structuredClone(b0);
  const p = b.seats[seat]!;
  if (b.phase === 'bet') {
    if (a.type === 'sitout') { p.out = true; b.events.push({ t: 'bjsit', seat }); }
    else if (a.type === 'bet') {
      const v = Math.floor(Number(a.amount));
      if (!(v >= L.min && v <= L.max && v > 0)) throw new Error(`bet ${L.min} to ${L.max}`);
      p.stack -= v;
      p.hands = [{ cards: [], bet: v, done: false, doubled: false, split: false }];
      b.events.push({ t: 'bjbet', seat, amount: v });
    } else throw new Error('bet or sit out');
    const nx = next(b, seat, (q) => !q.out && !q.hands.length);
    if (nx >= 0) b.toAct = nx; else deal(b);
    return b;
  }
  const j = b.active, h = p.hands[j];
  const give = (hand: number, doubled = false, amount = 0) => {
    const c = draw(b), t = p.hands[hand];
    t.cards.push(c);
    b.events.push({ t: 'bjcard', seat, hand, card: c, doubled, amount });
    if (total(t.cards).n >= 21 || doubled) t.done = true;
  };
  if (a.type === 'hit') give(j);
  else if (a.type === 'stand') { h.done = true; b.events.push({ t: 'bjstand', seat, hand: j }); }
  else if (a.type === 'double') {
    if (!L.double) throw new Error('cannot double');
    const extra = h.bet;
    p.stack -= extra;
    h.bet += extra;
    h.doubled = true;
    give(j, true, extra);
  } else if (a.type === 'split') {
    if (!L.split) throw new Error('cannot split');
    p.stack -= h.bet;
    const aces = rankOf(h.cards[0]) === 14;
    const second: BJHand = { cards: [h.cards.pop()!], bet: h.bet, done: false, doubled: false, split: true };
    h.split = true;
    p.hands.push(second);
    b.events.push({ t: 'bjsplit', seat, amount: second.bet });
    give(0);
    give(1);
    if (aces) h.done = second.done = true; // split aces get one card each
  } else throw new Error('hit, stand, double or split');
  advance(b);
  return b;
}

/** Timer default: sit the round out, or stand. */
export const autoBJ = (b: BJ): BJAction => (b.phase === 'bet' ? { type: 'sitout' } : { type: 'stand' });

/** Player cards are public; the dealer's second card stays hidden until the round is over. */
export function bjView(b: BJ): Omit<BJ, 'deck' | 'events'> {
  const { deck: _d, events: _e, ...rest } = b;
  const v = structuredClone(rest);
  if (!v.done) v.dealer = v.dealer.map((c, i) => (i ? HIDDEN : c));
  return v;
}
