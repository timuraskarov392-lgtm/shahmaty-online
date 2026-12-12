import { Chess } from 'chess.js';
const win = c => (c === 'w' ? 'белые' : 'чёрные'), other = c => (c === 'w' ? 'b' : 'w');
export class Game {
  constructor() { this.players = { w: null, b: null }; this.reset(); }
  get full() { return !!(this.players.w && this.players.b); }
  reset() { this.chess = new Chess(); this.clock = { w: 600000, b: 600000 }; this.since = null; this.result = null; this.drawBy = null; this.again = new Set(); }
  join(token) {
    for (const c of ['w', 'b']) if (this.players[c] === token) return c;
    for (const c of Math.random() < 0.5 ? ['w', 'b'] : ['b', 'w'])
      if (!this.players[c]) { this.players[c] = token; if (this.full) this.since = Date.now(); return c; }
    return null;
  }
  tick(now = Date.now()) {
    if (!this.since || this.result) return false;
    const c = this.chess.turn(); this.clock[c] -= now - this.since; this.since = now;
    if (this.clock[c] > 0) return false;
    this.clock[c] = 0; this.result = `Время вышло. Победили ${win(other(c))}`; return true;
  }
  move(color, { from, to, promotion } = {}) {
    this.tick();
    if (this.result || !this.full || color !== this.chess.turn()) return false;
    try { this.chess.move({ from, to, promotion }); } catch { return false; }
    this.drawBy = null;
    if (this.chess.isCheckmate()) this.result = `Мат. Победили ${win(color)}`;
    else if (this.chess.isStalemate()) this.result = 'Пат. Ничья';
    else if (this.chess.isDraw()) this.result = 'Ничья';
    return true;
  }
  resign(color) { if (this.full && !this.result) this.result = `Сдача. Победили ${win(other(color))}`; }
  draw(color) {
    if (!this.full || this.result) return;
    if (this.drawBy && this.drawBy !== color) this.result = 'Ничья по соглашению'; else this.drawBy = color;
  }
  rematch(color) {
    if (!this.result) return false;
    this.again.add(color);
    if (this.again.size < 2) return false;
    this.players = { w: this.players.b, b: this.players.w }; this.reset(); this.since = Date.now(); return true;
  }
  state() {
    this.tick();
    const h = this.chess.history({ verbose: true });
    return { fen: this.chess.fen(), turn: this.chess.turn(), check: this.chess.inCheck(), full: this.full,
      moves: this.result || !this.full ? [] : this.chess.moves({ verbose: true }).map(m => [m.from, m.to, m.promotion || '']),
      history: h.map(m => m.san), last: h.at(-1) || null, clock: this.clock, result: this.result, drawBy: this.drawBy };
  }
}
