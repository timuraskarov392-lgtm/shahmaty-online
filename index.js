import express from 'express';
import { createServer } from 'node:http';
import { randomBytes, randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import pg from 'pg';
import { Game } from './game.js';

const app = express(), http = createServer(app), io = new Server(http, { maxHttpBufferSize: 32768, cors: { origin: 'https://timuraskarov392-lgtm.github.io' } });
const file = name => fileURLToPath(new URL(name, import.meta.url));
app.get('/', (_, res) => res.sendFile(file('./index.html')));
app.get('/app.js', (_, res) => res.sendFile(file('./app.js')));
const rooms = new Map(); let waiting = null;
const SECRET = process.env.RATING_SECRET || randomBytes(32).toString('hex');
const mac = data => createHmac('sha256', SECRET).update(data).digest('base64url');
const sign = p => { const d = Buffer.from(JSON.stringify({ id: p.id, r: p.r, n: p.n, w: p.w, l: p.l, d: p.d, h: p.h, a: p.a, g: p.g, o: p.o })).toString('base64url'); return d + '.' + mac(d); };
const load = str => {
  const [d, m] = String(str || '').split('.');
  if (d && m === mac(d)) try { return { w: 0, l: 0, d: 0, ...JSON.parse(Buffer.from(d, 'base64url')) }; } catch {}
  return { r: 1200, n: 0, w: 0, l: 0, d: 0 };
};
let fails = 0, locked = 0;
import { readFileSync } from 'node:fs';
const fromFile = ['/etc/secrets/database_url', '/etc/secrets/database_url.txt'].map(p => { try { return readFileSync(p, 'utf8'); } catch { return ''; } }).find(Boolean) || '';
const pick = text => String(text || '').match(/postgres(?:ql)?:\/\/[^\s'"]+/)?.[0]?.replace(/channel_binding=[^&]*&?/, '').replace(/[?&]$/, '');
const dbUrl = pick(process.env.DATABASE_URL) || pick(fromFile);
console.log('DB: переменная', process.env.DATABASE_URL ? 'есть (' + process.env.DATABASE_URL.length + ' знаков)' : 'пустая', '| файл', fromFile ? 'есть (' + fromFile.length + ' знаков)' : 'нет');
if (!dbUrl) console.error('DB: нигде нет строки, начинающейся с postgresql://');
const db = dbUrl ? new pg.Pool({ connectionString: dbUrl, max: 5, ssl: { rejectUnauthorized: false } }) : null;
db?.query('select 1').then(() => console.log('DB: подключено')).catch(e => console.error('DB: не удалось подключиться:', e.code || e.message));
db?.query(`create table if not exists players(id text primary key, name text, av int, r int);
  create table if not exists messages(id bigserial primary key, a text not null, b text not null, from_id text not null, text text not null, at timestamptz default now(), read_at timestamptz);
  create index if not exists messages_pair on messages(a, b, id);
  create table if not exists blocks(blocker text not null, blocked text not null, primary key(blocker, blocked));
  create table if not exists bans(id text primary key, ip text, reason text, at timestamptz default now())`).catch(e => console.error('DB:', e.message));
const blocked = async (x, y) => !!db && (await db.query('select 1 from blocks where (blocker=$1 and blocked=$2) or (blocker=$2 and blocked=$1) limit 1', [x, y])).rowCount > 0;
const banned = new Map();
db?.query('select id, ip, reason from bans').then(r => r.rows.forEach(b => banned.set(b.id, b))).catch(() => {});
const ipOf = s => String(s.handshake.headers['x-forwarded-for'] || s.handshake.address || '').split(',')[0].trim();
const isBanned = (id, ip) => banned.has(id) || (!!ip && [...banned.values()].some(b => b.ip && b.ip === ip));
const adminErr = d => {
  const secret = Buffer.from(process.env.ADMIN_KEY || ''), key = Buffer.from(String(d?.key || ''));
  if (secret.length < 12) return 'На сервере не задан ADMIN_KEY (минимум 12 знаков)';
  if (Date.now() < locked) return 'Слишком много попыток. Подождите 10 минут';
  if (key.length !== secret.length || !timingSafeEqual(key, secret)) { if (++fails >= 5) { locked = Date.now() + 600000; fails = 0; } return 'Неверный пароль'; }
  fails = 0; return null;
};
const pair = (x, y) => (x < y ? [x, y] : [y, x]);
const known = new Map(), pairs = new Map();
const rankOf = r => [600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600].filter(x => r >= x).length;
function rate(room) {
  const g = room.game;
  if (!g.result) { room.rated = false; return; }
  if (room.rated || !g.full) return;
  room.rated = true;
  if (g.chess.history().length < 10) return;
  const a = room.profiles[g.players.w], b = room.profiles[g.players.b];
  if (a.id === b.id) return;
  const key = [a.id, b.id].sort().join(':'), recent = (pairs.get(key) || []).filter(t => Date.now() - t < 3600000);
  if (recent.length >= 3) return;
  pairs.set(key, [...recent, Date.now()]);
  const before = [a.r, b.r];
  const score = /Ничья|Пат/.test(g.result) ? 0.5 : g.result.includes('белые') ? 1 : 0;
  const delta = Math.round(32 * (score - 1 / (1 + 10 ** ((b.r - a.r) / 400))));
  if (score === 1) { a.w++; b.l++; } else if (score === 0) { a.l++; b.w++; } else { a.d++; b.d++; }
  a.r += delta; b.r -= delta; a.n++; b.n++;
  [a, b].forEach((p, k) => { p.h = [...(p.h?.length ? p.h : [before[k]]), p.r].slice(-10); p.a = (p.a || 0) | (1 << rankOf(before[k])) | (1 << rankOf(p.r)); known.set(p.id, p); });
  for (const p of [a, b]) p.socket.emit('profile', sign(p));
}
const online = new Map(), pending = new Set();
const info = new Map(), card = p => ({ id: p.id, name: p.name, av: p.av, r: p.r, w: p.w });
const newRoom = () => { let id; do id = String(randomInt(100000, 1000000)); while (rooms.has(id)); rooms.set(id, { game: new Game(), seen: Date.now(), profiles: {} }); return id; };
const send = id => {
  const room = rooms.get(id), state = room.game.state();
  rate(room);
  const players = {};
  for (const c of ['w', 'b']) { const p = room.profiles[room.game.players[c]]; if (p) players[c] = { name: p.name, av: p.av, r: p.r }; }
  io.to(id).emit('state', { ...state, players });
};

io.on('connection', socket => {
  const token = String(socket.handshake.auth.token || '').slice(0, 64);
  if (token.length < 16) return socket.disconnect();
  let id = null, color = null, count = 0;
  const me = { ...load(socket.handshake.auth.profile), name: String(socket.handshake.auth.name || 'Игрок').slice(0, 16), av: Math.min(9, Math.max(0, socket.handshake.auth.av | 0)), socket };
  const limiter = setInterval(() => (count = 0), 1000);
  socket.use((_, next) => { if (++count <= 10) next(); });
  if (!me.id) me.id = String(randomInt(10000000, 100000000));
  me.ip = ipOf(socket);
  if (isBanned(me.id, me.ip)) { clearInterval(limiter); socket.emit('banned'); return socket.disconnect(true); }
  socket.emit('profile', sign(me));
  if (!online.has(me.id)) online.set(me.id, new Set());
  online.get(me.id).add(socket.id);
  info.set(me.id, me);
  known.set(me.id, me);
  const to = id => [...(online.get(String(id)) ?? [])];
  const reply = (ack, v) => typeof ack === 'function' && ack(v);
  socket.on('presence', (ids, ack) => reply(ack, Array.isArray(ids) ? ids.slice(0, 100).filter(i => to(i).length).map(i => card(info.get(i))) : []));
  socket.on('players', ack => reply(ack, [...known.values()].map(card).sort((a, b) => b.r - a.r).slice(0, 50)));
  socket.on('friend-request', async (id, ack) => {
    const list = to(id);
    if (!list.length || String(id) === me.id || await blocked(me.id, String(id)).catch(() => false)) return reply(ack, false);
    pending.add(me.id + '>' + id); io.to(list).emit('friend-request', { id: me.id, name: me.name }); reply(ack, true);
  });
  socket.on('friend-accept', id => { if (pending.delete(id + '>' + me.id) && to(id).length) io.to(to(id)).emit('friend-added', { id: me.id, name: me.name }); });
  socket.on('invite', async (id, ack) => {
    const list = to(id);
    if (!list.length || await blocked(me.id, String(id)).catch(() => false)) return reply(ack, null);
    const room = newRoom(); io.to(list).emit('invite', { name: me.name, room }); reply(ack, room);
  });
  socket.on('disconnect', () => { const s = online.get(me.id); s?.delete(socket.id); if (s && !s.size) { online.delete(me.id); info.delete(me.id); } });
  const enter = room => {
    const r = rooms.get(room);
    if (!r) return socket.emit('problem', 'Комната не найдена');
    const c = r.game.join(token);
    if (!c) return socket.emit('problem', 'В комнате уже два игрока');
    if (id) socket.leave(id);
    const old = r.profiles[token];
    r.profiles[token] = old ? Object.assign(old, { name: me.name, av: me.av, socket }) : me;
    id = room; color = c; socket.join(id);
    socket.emit('joined', { room: id, color }); send(id);
  };
  const act = fn => { const r = rooms.get(id); if (r) { fn(r.game); r.seen = Date.now(); send(id); } };
  socket.on('create', () => enter(newRoom()));
  socket.on('join', room => enter(String(room)));
  socket.on('quick', () => {
    const w = waiting && rooms.get(waiting.room);
    if (w && waiting.token !== token && !w.game.full && io.sockets.adapter.rooms.has(waiting.room)) { enter(waiting.room); waiting = null; }
    else { const room = newRoom(); waiting = { room, token }; enter(room); }
  });
  socket.on('move', m => act(g => { if (!m || !g.move(color, m)) socket.emit('problem', 'Ход отклонён'); }));
  socket.on('voice', d => {
    if (!id || !d || !['ready', 'off', 'offer', 'answer'].includes(d.type)) return;
    socket.to(id).emit('voice', { type: d.type, sdp: typeof d.sdp === 'string' ? d.sdp : undefined });
  });
  socket.on('admin', (d, ack) => {
    const secret = Buffer.from(process.env.ADMIN_KEY || ''), key = Buffer.from(String(d?.key || ''));
    if (secret.length < 12) return reply(ack, 'На сервере не задан ADMIN_KEY (минимум 12 знаков)');
    if (Date.now() < locked) return reply(ack, 'Слишком много попыток. Подождите 10 минут');
    if (key.length !== secret.length || !timingSafeEqual(key, secret)) {
      if (++fails >= 5) { locked = Date.now() + 600000; fails = 0; }
      return reply(ack, 'Неверный пароль');
    }
    fails = 0;
    const p = info.get(String(d.id));
    if (!p) return reply(ack, 'Игрок не в сети');
    const coins = Math.max(-100000, Math.min(100000, Math.trunc(Number(d.coins)) || 0));
    const board = Math.trunc(Number(d.board));
    p.g = (p.g || 0) + coins;
    if (board > 0 && board < 10) p.o = (p.o || 0) | (1 << board);
    io.to(to(p.id)).emit('profile', sign(p));
    reply(ack, 'Выдано игроку ' + p.name);
  });
  db?.query('insert into players(id,name,av,r) values($1,$2,$3,$4) on conflict(id) do update set name=$2, av=$3, r=$4', [me.id, me.name, me.av, me.r]).catch(() => {});
  let last = 0;
  const safe = fn => async (d, ack) => { try { await fn(d || {}, ack); } catch (e) { console.error('DM:', e.message); reply(ack, { error: 'Ошибка базы: ' + String(e.code || e.message).slice(0, 60) }); } };
  socket.on('dm:send', safe(async (d, ack) => {
    const text = String(d.text || '').trim().slice(0, 500), peer = String(d.to || '');
    if (!db) return reply(ack, { error: 'База данных не подключена' });
    if (!text || !/^\d{8}$/.test(peer) || peer === me.id) return reply(ack, { error: 'Нельзя отправить' });
    if (Date.now() - last < 400) return reply(ack, { error: 'Слишком быстро' });
    if (await blocked(me.id, peer)) return reply(ack, { error: 'Сообщение не отправлено' });
    last = Date.now();
    const [a, b] = pair(me.id, peer);
    const { rows } = await db.query('insert into messages(a,b,from_id,text) values($1,$2,$3,$4) returning id, at', [a, b, me.id, text]);
    const msg = { id: rows[0].id, from: me.id, to: peer, text, at: rows[0].at, name: me.name, av: me.av };
    io.to([...to(peer), ...to(me.id)]).emit('dm:new', msg);
    reply(ack, { ok: true });
  }));
  const cardOf = async id => {
    const p = known.get(id);
    if (p) return { id, name: p.name, av: p.av, r: p.r, w: p.w || 0, l: p.l || 0, d: p.d || 0, a: p.a || 0, online: to(id).length > 0 };
    const { rows } = db ? await db.query('select id, name, av, r from players where id=$1', [id]) : { rows: [] };
    return rows[0] ? { ...rows[0], w: 0, l: 0, d: 0, online: false } : null;
  };
  socket.on('user:get', safe(async (id, ack) => reply(ack, /^\d{8}$/.test(String(id)) ? await cardOf(String(id)) : null)));
  socket.on('friend-remove', id => { if (/^\d{8}$/.test(String(id))) io.to(to(String(id))).emit('friend-removed', { id: me.id }); });
  socket.on('block', safe(async (id, ack) => {
    id = String(id);
    if (!db || !/^\d{8}$/.test(id) || id === me.id) return reply(ack, false);
    await db.query('insert into blocks(blocker, blocked) values($1,$2) on conflict do nothing', [me.id, id]);
    io.to(to(id)).emit('friend-removed', { id: me.id });
    reply(ack, true);
  }));
  socket.on('unblock', safe(async (id, ack) => { if (db) await db.query('delete from blocks where blocker=$1 and blocked=$2', [me.id, String(id)]); reply(ack, true); }));
  socket.on('block:list', safe(async (d, ack) => {
    if (!db) return reply(ack, []);
    const { rows } = await db.query('select b.blocked id, p.name from blocks b left join players p on p.id = b.blocked where b.blocker=$1', [me.id]);
    reply(ack, rows);
  }));
  socket.on('dm:list', safe(async (d, ack) => {
    if (!db) return reply(ack, []);
    const { rows } = await db.query(`select p.id peer, pl.name, pl.av, pl.r, m.text, m.at, m.from_id,
      (select count(*)::int from messages x where x.a = m.a and x.b = m.b and x.from_id <> $1 and x.read_at is null) unread
      from (select distinct on (a, b) * from messages where a = $1 or b = $1 order by a, b, id desc) m
      cross join lateral (select case when m.a = $1 then m.b else m.a end id) p
      left join players pl on pl.id = p.id order by m.id desc limit 50`, [me.id]);
    reply(ack, rows.map(r => ({ ...r, online: to(r.peer).length > 0 })));
  }));
  socket.on('dm:history', safe(async (d, ack) => {
    const peer = String(d.with || '');
    if (!db || !/^\d{8}$/.test(peer)) return reply(ack, []);
    const [a, b] = pair(me.id, peer);
    const { rows } = await db.query('select id, from_id, text, at, read_at from messages where a=$1 and b=$2 order by id desc limit 60', [a, b]);
    reply(ack, rows.reverse());
  }));
  socket.on('dm:read', safe(async d => {
    const peer = String(d.with || '');
    if (!db || !/^\d{8}$/.test(peer)) return;
    const [a, b] = pair(me.id, peer);
    await db.query('update messages set read_at = now() where a=$1 and b=$2 and from_id=$3 and read_at is null', [a, b, peer]);
    io.to(to(peer)).emit('dm:read', { by: me.id });
  }));
  socket.on('admin:ban', safe(async (d, ack) => {
    const err = adminErr(d); if (err) return reply(ack, err);
    const id = String(d.id || '');
    if (!/^\d{8}$/.test(id) || id === me.id) return reply(ack, 'Неверный ID или это вы сами');
    if (!db) return reply(ack, 'База данных не подключена');
    const ip = d.byIp ? (known.get(id)?.ip || info.get(id)?.ip || null) : null, reason = String(d.reason || '').slice(0, 100);
    await db.query('insert into bans(id, ip, reason) values($1,$2,$3) on conflict(id) do update set ip=$2, reason=$3', [id, ip, reason]);
    banned.set(id, { id, ip, reason });
    for (const [pid, p] of info) if (pid === id || (ip && p.ip === ip)) for (const sid of to(pid)) { const t = io.sockets.sockets.get(sid); t?.emit('banned'); t?.disconnect(true); }
    reply(ack, 'Игрок ' + id + ' заблокирован' + (ip ? ' (и по IP)' : ''));
  }));
  socket.on('admin:unban', safe(async (d, ack) => {
    const err = adminErr(d); if (err) return reply(ack, err);
    const id = String(d.id || ''); banned.delete(id);
    await db?.query('delete from bans where id=$1', [id]);
    reply(ack, 'Разблокирован ' + id);
  }));
  socket.on('admin:bans', safe(async (d, ack) => {
    const err = adminErr(d); if (err) return reply(ack, { error: err });
    const names = db ? (await db.query('select id, name from players')).rows : [];
    reply(ack, { list: [...banned.values()].map(b => ({ id: b.id, reason: b.reason, ip: !!b.ip, name: names.find(n => n.id === b.id)?.name })) });
  }));
  socket.on('resign', () => act(g => g.resign(color)));
  socket.on('draw', () => act(g => g.draw(color)));
  socket.on('rematch', () => act(g => { if (g.rematch(color)) io.to(id).emit('swap'); }));
  socket.on('chat', text => { if (id && typeof text === 'string' && text.trim()) io.to(id).emit('chat', { color, text: text.slice(0, 200) }); });
  socket.on('disconnect', () => clearInterval(limiter));
});
setInterval(() => {
  for (const [id, r] of rooms) {
    if (r.game.tick()) send(id);
    if (Date.now() - r.seen > 3600000 && !io.sockets.adapter.rooms.has(id)) rooms.delete(id);
  }
}, 500);
const port = process.env.PORT || 3000;
http.listen(port, () => console.log('http://localhost:' + port));
