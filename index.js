import express from 'express';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Game } from './game.js';

const app = express(), http = createServer(app), io = new Server(http, { maxHttpBufferSize: 4096 });
const file = name => fileURLToPath(new URL(name, import.meta.url));
app.get('/', (_, res) => res.sendFile(file('./index.html')));
app.get('/app.js', (_, res) => res.sendFile(file('./app.js')));
const rooms = new Map(); let waiting = null;
const newRoom = () => { const id = randomBytes(8).toString('hex'); rooms.set(id, { game: new Game(), seen: Date.now() }); return id; };
const send = id => io.to(id).emit('state', rooms.get(id).game.state());

io.on('connection', socket => {
  const token = String(socket.handshake.auth.token || '').slice(0, 64);
  if (token.length < 16) return socket.disconnect();
  let id = null, color = null, count = 0;
  const limiter = setInterval(() => (count = 0), 1000);
  socket.use((_, next) => { if (++count <= 10) next(); });
  const enter = room => {
    const r = rooms.get(room);
    if (!r) return socket.emit('problem', 'Комната не найдена');
    const c = r.game.join(token);
    if (!c) return socket.emit('problem', 'В комнате уже два игрока');
    if (id) socket.leave(id);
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
