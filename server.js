const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const session = require('express-session');
const bcrypt = require('bcrypt');
const cookieParser = require('cookie-parser');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');

let db = { users: [], messages: [], blocks: [], rooms: ['general', 'toys', 'reviews', 'offtopic'] };
if (fs.existsSync(DB_FILE)) {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { console.error('DB load error', e); }
}
function saveDB() { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

const onlineUsers = new Map();

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'retro-irc-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(sessionMiddleware);
app.use(express.static(path.join(__dirname, 'public')));

function getIP(req) {
  return req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
}

function requireAuth(req, res, next) {
  if (req.session.userId) return next();
  res.redirect('/login.html');
}

app.get('/', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'chat.html'));
});

app.get('/login.html', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/register.html', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

app.post('/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password || username.length < 3 || password.length < 4) {
    return res.status(400).send('Username min 3 chars, password min 4');
  }
  if (db.users.find(u => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(400).send('Username taken');
  }
  const hash = await bcrypt.hash(password, 10);
  const user = {
    id: Date.now().toString(),
    username,
    password: hash,
    ip: getIP(req),
    registeredAt: new Date().toISOString(),
    lastIP: getIP(req),
    lastSeen: new Date().toISOString()
  };
  db.users.push(user);
  saveDB();
  req.session.userId = user.id;
  req.session.username = user.username;
  res.redirect('/');
});

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).send('Invalid credentials');
  }
  user.lastIP = getIP(req);
  user.lastSeen = new Date().toISOString();
  saveDB();
  req.session.userId = user.id;
  req.session.username = user.username;
  res.redirect('/');
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login.html');
  });
});

app.get('/admin/users', (req, res) => {
  const list = db.users.map(u => ({
    id: u.id,
    username: u.username,
    ip: u.ip,
    lastIP: u.lastIP,
    registeredAt: u.registeredAt,
    lastSeen: u.lastSeen
  }));
  res.json(list);
});

// Share session with Socket.io
io.use((socket, next) => {
  sessionMiddleware(socket.request, {}, next);
});

io.on('connection', (socket) => {
  const sess = socket.request.session;
  if (!sess || !sess.userId) {
    socket.disconnect();
    return;
  }
  const username = sess.username;
  socket.username = username;
  onlineUsers.set(username, socket.id);
  console.log(`${username} connected from ${socket.handshake.address}`);

  const user = db.users.find(u => u.username === username);
  if (user) {
    user.lastSeen = new Date().toISOString();
    user.lastIP = socket.handshake.address;
    saveDB();
  }

  db.rooms.forEach(room => socket.join(room));

  socket.emit('init', {
    username,
    rooms: db.rooms,
    history: db.messages.slice(-300),
    blocks: db.blocks.filter(b => b.blocker === username).map(b => b.blocked)
  });

  broadcastPresence();

  socket.on('message', (data) => {
    const { room, text } = data;
    if (!text || !room || !db.rooms.includes(room)) return;
    const msg = {
      id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
      room,
      username,
      text: String(text).slice(0, 500),
      timestamp: new Date().toISOString(),
      type: 'public'
    };
    db.messages.push(msg);
    if (db.messages.length > 5000) db.messages = db.messages.slice(-4000);
    saveDB();
    io.to(room).emit('message', msg);
  });

  socket.on('pm', (data) => {
    const { to, text } = data;
    if (!text || !to || to === username) return;
    if (isBlocked(to, username) || isBlocked(username, to)) return;
    const msg = {
      id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
      from: username,
      to,
      text: String(text).slice(0, 500),
      timestamp: new Date().toISOString(),
      type: 'pm'
    };
    db.messages.push(msg);
    saveDB();
    const targetId = onlineUsers.get(to);
    if (targetId) io.to(targetId).emit('pm', msg);
    socket.emit('pm', msg);
  });

  socket.on('block', (target) => {
    if (!target || target === username) return;
    if (!db.blocks.find(b => b.blocker === username && b.blocked === target)) {
      db.blocks.push({ blocker: username, blocked: target });
      saveDB();
    }
    socket.emit('blocks', db.blocks.filter(b => b.blocker === username).map(b => b.blocked));
    broadcastPresence();
  });

  socket.on('unblock', (target) => {
    db.blocks = db.blocks.filter(b => !(b.blocker === username && b.blocked === target));
    saveDB();
    socket.emit('blocks', db.blocks.filter(b => b.blocker === username).map(b => b.blocked));
    broadcastPresence();
  });

  socket.on('join', (room) => {
    if (db.rooms.includes(room)) socket.join(room);
  });

  socket.on('disconnect', () => {
    onlineUsers.delete(username);
    broadcastPresence();
  });
});

function isBlocked(blocker, blocked) {
  return db.blocks.some(b => b.blocker === blocker && b.blocked === blocked);
}

function broadcastPresence() {
  const allOnline = Array.from(onlineUsers.keys());
  for (const [sockId, sock] of io.sockets.sockets) {
    if (!sock.username) continue;
    const visible = allOnline.filter(u => {
      if (u === sock.username) return true;
      return !isBlocked(sock.username, u) && !isBlocked(u, sock.username);
    });
    sock.emit('presence', visible);
  }
}

server.listen(PORT, () => {
  console.log(`Retro IRC chat running at http://localhost:${PORT}`);
  console.log(`Admin users (JSON): http://localhost:${PORT}/admin/users`);
});
