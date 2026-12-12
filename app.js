const $ = id => document.getElementById(id);
const token = sessionStorage.token || (sessionStorage.token = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'));
const socket = io({ auth: { token } });
const G = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
let me = 'w', room = location.hash.slice(1), state, sel = null, flip = false, received = 0;
socket.on('connect', () => room && socket.emit('join', room));
socket.on('disconnect', () => ($('status').textContent = 'Связь потеряна, переподключаемся…'));
socket.on('joined', d => { room = d.room; me = d.color; location.hash = room; $('lobby').hidden = true; $('game').hidden = false; });
socket.on('state', s => { state = s; sel = null; received = Date.now(); render(); });
socket.on('swap', () => socket.emit('join', room));
socket.on('problem', t => ($('status').textContent = t));
socket.on('chat', m => { const p = document.createElement('div'); p.textContent = (m.color === me ? 'Вы: ' : 'Соперник: ') + m.text; $('log').append(p); });
const time = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const bottom = () => ((me === 'b') !== flip ? 'b' : 'w');
function render() {
  const cells = state.fen.split(' ')[0].replace(/\d/g, n => '.'.repeat(n)).replace(/\//g, '');
  $('board').replaceChildren(...Array.from({ length: 64 }, (_, i) => {
    const j = bottom() === 'b' ? 63 - i : i, sq = 'abcdefgh'[j % 8] + (8 - Math.floor(j / 8)), p = cells[j], el = document.createElement('button');
    const color = p === p.toUpperCase() ? 'w' : 'b';
    el.className = [(j + Math.floor(j / 8)) % 2 && 'd', (sel === sq || state.last?.from === sq || state.last?.to === sq) && 'h',
      state.turn === me && state.moves.some(m => m[0] === sel && m[1] === sq) && 'm',
      state.check && p.toLowerCase() === 'k' && color === state.turn && 'k'].filter(Boolean).join(' ');
    if (p !== '.') { const s = document.createElement('span'); s.className = color; s.textContent = G[p.toLowerCase()] + '\uFE0E'; el.append(s); }
    el.ariaLabel = sq; el.onclick = () => click(sq, p !== '.' && color === me);
    return el;
  }));
  $('status').textContent = state.result || (!state.full ? 'Ждём соперника. Отправьте ему ссылку' :
    state.drawBy && state.drawBy !== me ? 'Соперник предлагает ничью' : state.turn === me ? 'Ваш ход' : 'Ход соперника');
  $('history').textContent = state.history.map((m, i) => (i % 2 ? '' : i / 2 + 1 + '. ') + m).join(' ');
  clocks();
}
function clocks() {
  for (const [id, c] of [['bottom', bottom()], ['top', bottom() === 'w' ? 'b' : 'w']]) {
    const run = state.full && !state.result && state.turn === c ? Date.now() - received : 0;
    $(id).textContent = `${c === me ? 'Вы' : 'Соперник'}  ${time(Math.max(0, state.clock[c] - run))}`;
  }
}
setInterval(() => state && clocks(), 250);
function click(to, own) {
  if (state.turn !== me) return;
  const m = state.moves.find(m => m[0] === sel && m[1] === to);
  if (m) {
    let promotion = m[2] ? prompt('Фигура: q ферзь, r ладья, b слон, n конь', 'q') : undefined;
    if (m[2] && !['q', 'r', 'b', 'n'].includes(promotion)) promotion = 'q';
    socket.emit('move', { from: sel, to, promotion }); sel = null;
  } else sel = own ? to : null;
  render();
}
for (const id of ['quick', 'create', 'draw', 'rematch']) $(id).onclick = () => socket.emit(id);
$('resign').onclick = () => confirm('Сдать партию?') && socket.emit('resign');
$('flip').onclick = () => { flip = !flip; render(); };
$('copy').onclick = () => navigator.clipboard?.writeText(location.href);
$('msg').onkeydown = e => { if (e.key === 'Enter') { socket.emit('chat', e.target.value); e.target.value = ''; } };
