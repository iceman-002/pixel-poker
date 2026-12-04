// Blackjack: state adapter (turn ring, bets, controls) and event animations.
import { total, type BJEv, type BJPay } from '../shared/blackjack.js';
import type { HandView, RoomView } from '../shared/protocol.js';
import type { Animator } from './anim';
import { newCard, fmt, type CardObj, type P } from './scene';
import { BJ_SLOTS, SHOE, TRAY, TAGS, dealerPos, handPos, newBJTable, bjBetPos, type Tag } from './bjview';
import { E } from './fx';
import { sfx } from './audio';

/** Present a Blackjack round as a hand-shaped view so seats, turn ring and timer work unchanged. */
export function bjAsHand(s: RoomView): HandView {
  const b = s.bj!;
  return {
    rules: b.rules, level: s.level, dealer: -1, boards: [[]], street: 0, toAct: b.toAct, currentBet: 0,
    minRaise: 0, raises: 0, bomb: false, done: b.done, awards: [],
    seats: b.seats.map((p) => {
      if (!p) return null;
      const bet = b.done ? 0 : p.hands.reduce((a, h) => a + h.bet, 0);
      return { id: p.id, name: p.name, stack: p.stack, hole: [], bet, total: bet, folded: p.out, allIn: false, acted: false, shown: true };
    }),
  };
}

function dealCard(an: Animator, card: number, to: P & { s: number }, delay = 0): [CardObj, Promise<void>] {
  const o = newCard(card, SHOE, 0.6, 11);
  o.rot = Math.PI * 1.5;
  sfx('deal', delay);
  return [o, an.sc.tw.to(o, { x: to.x, y: to.y, s: to.s, rot: 0 }, 0.32, E.outQuad, delay)];
}

/** Slide every card of a seat (or the dealer) to its new spot. */
function arrange(an: Animator, seat: number) {
  const hands = an.sc.bj.hands[seat];
  hands.forEach((cards, j) => cards.forEach((o, i) => {
    const t = handPos(an.sc, seat, j, hands.length, i, cards.length);
    void an.sc.tw.to(o, { x: t.x, y: t.y, s: t.s }, 0.22, E.inOutQuad);
  }));
}

async function sticker(an: Animator, seat: number, hand: number, text: string, c: number) {
  const tag: Tag = { text, c, s: 0 };
  an.sc.bj.tags.set(`${seat}:${hand}`, tag);
  await an.sc.tw.to(tag, { s: 1 }, 0.28, E.outBack);
}

async function checkHand(an: Animator, seat: number, hand: number) {
  const sc = an.sc, cards = sc.bj.hands[seat][hand], n = total(cards.map((o) => o.c)).n;
  const at = cards[cards.length - 1];
  if (n > 21) {
    sfx('fold');
    sc.shake = 4;
    for (let k = 0; k < 14; k++) sc.px.add({ x: at.x, y: at.y, vx: (Math.random() - 0.5) * 80, vy: -Math.random() * 60, g: 170, life: 0.7, c: [8, 9, 2][k % 3], sz: 2 });
    await sticker(an, seat, hand, 'BUST', 8);
    await an.wait(0.4);
  } else if (n === 21) {
    sc.px.sparkle(at.x, at.y, 12);
    sfx('check');
    await an.wait(0.25);
  }
}

async function flipDealer(an: Animator, cards: number[]) {
  const o = an.sc.bj.dealer[1];
  if (!o || o.face) return;
  o.c = cards[1];
  await an.sc.tw.to(o, { lift: -6 }, 0.18, E.outQuad);
  await an.sc.flip(o);
  await an.sc.tw.to(o, { lift: 0 }, 0.18, E.inQuad);
}

async function payOut(an: Animator, s: RoomView, results: BJPay[], dealer: number) {
  const sc = an.sc;
  if (!results.length) { an.banner('NO BETS', 6); await an.wait(0.9); return; }
  if (dealer > 21) { an.banner('DEALER BUSTS!', 11); sc.shake = 4; sfx('win'); sc.px.confetti(97, 96, 30); await an.wait(0.8); }
  for (const r of results) {
    const tag = sc.bj.tags.get(`${r.seat}:${r.hand}`);
    if (!tag || tag.text !== TAGS[r.result][0]) { sfx('tap'); await sticker(an, r.seat, r.hand, ...TAGS[r.result]); }
  }
  await an.wait(0.5);
  const seats = [...new Set(results.map((r) => r.seat))];
  const fly = async (from: P, to: P, amt: number) => {
    const fl = { fx: from.x, fy: from.y, tx: to.x, ty: to.y, k: 0, amt, trail: true };
    sc.flyers.push(fl);
    sfx('chip');
    await sc.tw.to(fl, { k: 1 }, 0.45, E.inOutQuad);
    sc.flyers = sc.flyers.filter((x) => x !== fl);
  };
  await Promise.all(seats.map(async (seat) => {
    const mine = results.filter((r) => r.seat === seat);
    const paid = mine.reduce((a, r) => a + r.amount, 0), bet = Math.round(sc.fx[seat].bet.t), net = paid - bet;
    const spot = bjBetPos(sc, seat);
    sc.fx[seat].bet.set(0, true);
    if (net < 0) await fly(spot, TRAY, -net);
    if (net > 0) await fly(TRAY, spot, net);
    if (paid > 0) {
      await fly(spot, BJ_SLOTS[sc.slot(seat)], paid);
      sc.fx[seat].stack.t += paid;
    }
    if (net) sc.bubble(seat, (net > 0 ? '+' : '-') + fmt(Math.abs(net)), net > 0 ? 3 : 8);
    if (net > 0) { const p = sc.seatPos(seat); sc.px.confetti(p.x, p.y - 6, mine.some((r) => r.result === 'blackjack') ? 60 : 28); sfx('win'); }
  }));
  if (s.seat >= 0 && results.some((r) => r.seat === s.seat && r.result === 'blackjack')) { an.banner('BLACKJACK!', 10); sc.shake = 5; }
  await an.wait(0.9);
}

export async function bjEvent(an: Animator, s: RoomView, e: BJEv) {
  const sc = an.sc, t = sc.bj;
  switch (e.t) {
    case 'bjstart':
      sc.resetHand();
      sc.bj = newBJTable();
      an.banner('PLACE YOUR BETS', 10);
      await an.wait(0.5);
      break;
    case 'bjbet':
      sc.bubble(e.seat, 'BET ' + fmt(e.amount), 1);
      await an.chips(e.seat, e.amount, false);
      break;
    case 'bjsit':
      sc.bubble(e.seat, 'SIT OUT', 5);
      sc.fx[e.seat].folded = true;
      await an.wait(0.25);
      break;
    case 'bjdeal': {
      const moves: Promise<void>[] = [];
      let k = 0;
      for (const x of e.seats) t.hands[x.seat] = [[]];
      for (let i = 0; i < 2; i++) {
        for (const x of e.seats) {
          const to = handPos(sc, x.seat, 0, 1, i, 2);
          const [o, p] = dealCard(an, x.cards[i], to, k++ * 0.16);
          t.hands[x.seat][0].push(o);
          moves.push(p.then(() => sc.flip(o)));
        }
        const [o, p] = dealCard(an, i ? -1 : e.up, { ...dealerPos(i, 2), s: 2 }, k++ * 0.16);
        t.dealer.push(o);
        moves.push(i ? p : p.then(() => sc.flip(o)));
      }
      await Promise.all(moves);
      for (const x of e.seats) if (total(x.cards).n === 21) {
        const p = t.hands[x.seat][0][1];
        sc.px.sparkle(p.x, p.y, 24);
        sfx('win');
        await sticker(an, x.seat, 0, 'BLACKJACK!', 10);
      }
      await an.wait(0.2);
      break;
    }
    case 'bjcard': {
      const cards = t.hands[e.seat]?.[e.hand];
      if (!cards) break;
      if (e.doubled) { sc.bubble(e.seat, 'DOUBLE!', 9); sfx('allin'); sc.shake = 2; await an.chips(e.seat, e.amount, false); }
      const [o, p] = dealCard(an, e.card, handPos(sc, e.seat, e.hand, t.hands[e.seat].length, cards.length, cards.length + 1));
      cards.push(o);
      arrange(an, e.seat);
      await p;
      await sc.flip(o);
      await checkHand(an, e.seat, e.hand);
      break;
    }
    case 'bjstand':
      sc.bubble(e.seat, 'STAND', 12);
      sfx('check');
      await an.wait(0.3);
      break;
    case 'bjsplit': {
      const first = t.hands[e.seat]?.[0];
      if (!first || first.length < 2) break;
      sc.bubble(e.seat, 'SPLIT!', 12);
      sfx('allin');
      t.hands[e.seat].push([first.pop()!]);
      arrange(an, e.seat);
      await an.chips(e.seat, e.amount, false);
      await an.wait(0.2);
      break;
    }
    case 'bjreveal':
      t.active = -1;
      document.getElementById('info')?.classList.remove('show'); // "X IS PLAYING" is over
      await an.wait(0.3);
      await flipDealer(an, e.cards);
      await an.wait(0.45);
      break;
    case 'bjdraw': {
      const n = t.dealer.length + 1;
      const [o, p] = dealCard(an, e.card, { ...dealerPos(n - 1, n), s: 2 });
      t.dealer.forEach((c, i) => { void sc.tw.to(c, { x: dealerPos(i, n).x }, 0.22, E.inOutQuad); });
      t.dealer.push(o);
      await p;
      await sc.flip(o);
      await an.wait(0.4);
      break;
    }
    case 'bjpay': await payOut(an, s, e.results, e.dealer); break;
  }
}
