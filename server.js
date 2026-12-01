const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const session = require('express-session');
const bcrypt = require('bcrypt');
const cookieParser = require('cookie-parser');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';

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

async function sendEmail(to, subject, html) {
  if (!RESEND_API_KEY) {
    console.log('No RESEND_API_KEY – email not sent:', subject, to);
    return;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'Retro Chat <onboarding@resend.dev>',
        to,
        subject,
        html
      })
    });
    if (!res.ok) console.error('Email error', await res.text());
  } catch (e) {
    console.error('Email failed', e);
  }
}

app.get('/', requireAuth, (req, res) => {
  const user = db.users.find(u => u.id === req.session.userId);
  if (!user || !user.verified) return res.redirect('/login.html?error=verify');
  res.sendFile(path.join(__dirname, 'public', 'chat.html'));
});

app.get('/login', (req, res) => res.redirect('/login.html'));
app.get('/register', (req, res) => res.redirect('/register.html'));
app.get('/forgot', (req, res) => res.redirect('/forgot.html'));

app.get('/login.html', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/register.html', (req, res) => {
  if (req.session.userId) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

app.get('/forgot.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'forgot.html'));
});

app.get('/reset.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'reset.html'));
});

app.post('/register', async (req, res) => {
  const { username, password, email, age, sex, race } = req.body;
  if (!username || !password || !email || !age || !sex || !race || username.length < 3 || password.length < 4) {
    return res.status(400).send('Username min 3, password min 4, email, Aldur/Age, Gender/Kyn and Kynþáttur/Race required');
  }
  const ageNum = parseInt(age, 10);
  if (isNaN(ageNum) || ageNum < 18 || ageNum > 120) {
    return res.status(400).send('Aldur/Age must be a number between 18 and 120');
  }
  if (db.users.find(u => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(400).send('Username taken');
  }
  if (db.users.find(u => u.email && u.email.toLowerCase() === email.toLowerCase())) {
    return res.status(400).send('Email already registered');
  }
  const hash = await bcrypt.hash(password, 10);
  const token = crypto.randomBytes(32).toString('hex');
  const user = {
    id: Date.now().toString(),
    username,
    email: email.toLowerCase(),
    age: ageNum,
    sex: String(sex).slice(0, 30),
    race: String(race).slice(0, 40),
    password: hash,
    verified: false,
    verifyToken: token,
    ip: getIP(req),
    registeredAt: new Date().toISOString(),
    lastIP: getIP(req),
    lastSeen: new Date().toISOString()
  };
  db.users.push(user);
  saveDB();

  const link = `${BASE_URL}/verify?token=${token}`;
  await sendEmail(email, 'Confirm your Retro Chat account',
    `<p>Click to confirm your account:</p><p><a href="${link}">${link}</a></p>`);

  res.send(`Account created. Check your email (${email}) for the confirmation link. Then <a href="/login.html">login</a>.`);
});

app.get('/verify', (req, res) => {
  const { token } = req.query;
  const user = db.users.find(u => u.verifyToken === token);
  if (!user) return res.status(400).send('Invalid or expired link');
  user.verified = true;
  delete user.verifyToken;
  saveDB();
  res.send('Email confirmed! You can now <a href="/login.html">login</a>.');
});

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).send('Invalid credentials');
  }
  if (!user.verified) {
    return res.status(403).send('Please confirm your email first. Check your inbox.');
  }
  user.lastIP = getIP(req);
  user.lastSeen = new Date().toISOString();
  saveDB();
  req.session.userId = user.id;
  req.session.username = user.username;
  res.redirect('/');
});

app.post('/forgot', async (req, res) => {
  const { email } = req.body;
  const user = db.users.find(u => u.email && u.email.toLowerCase() === email.toLowerCase());
  if (user) {
    const token = crypto.randomBytes(32).toString('hex');
    user.resetToken = token;
    user.resetExpires = Date.now() + 3600000; // 1 hour
    saveDB();
    const link = `${BASE_URL}/reset.html?token=${token}`;
    await sendEmail(email, 'Reset your Retro Chat password',
      `<p>Click to reset your password (valid 1 hour):</p><p><a href="${link}">${link}</a></p>`);
  }
  res.send('If that email is registered, a reset link was sent. Check your inbox.');
});

app.post('/reset', async (req, res) => {
  const { token, password } = req.body;
  if (!password || password.length < 4) return res.status(400).send('Password min 4 chars');
  const user = db.users.find(u => u.resetToken === token && u.resetExpires > Date.now());
  if (!user) return res.status(400).send('Invalid or expired reset link');
  user.password = await bcrypt.hash(password, 10);
  delete user.resetToken;
  delete user.resetExpires;
  saveDB();
  res.send('Password updated. You can now <a href="/login.html">login</a>.');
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
    email: u.email,
    verified: u.verified,
    ip: u.ip,
    lastIP: u.lastIP,
    registeredAt: u.registeredAt,
    lastSeen: u.lastSeen
  }));
  res.json(list);
});

// Socket.io (same as before)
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
  const user = db.users.find(u => u.id === sess.userId);
  if (!user || !user.verified) {
    socket.disconnect();
    return;
  }
  socket.username = username;
  onlineUsers.set(username, socket.id);
  console.log(`${username} connected from ${socket.handshake.address}`);

  user.lastSeen = new Date().toISOString();
  user.lastIP = socket.handshake.address;
  saveDB();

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
    const { to, text, image } = data;
    if ((!text && !image) || !to || to === username) return;
    if (isBlocked(to, username) || isBlocked(username, to)) return;
    if (image && image.length > 3 * 1024 * 1024) return; // ~2MB limit after base64
    const msg = {
      id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
      from: username,
      to,
      text: text ? String(text).slice(0, 500) : '',
      image: image || null,
      timestamp: new Date().toISOString(),
      type: 'pm'
    };
    db.messages.push(msg);
    if (db.messages.length > 2000) db.messages = db.messages.slice(-1500);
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

  socket.on('whois', (target) => {
    if (!target) return;
    const targetUser = db.users.find(u => u.username.toLowerCase() === String(target).toLowerCase());
    if (!targetUser) {
      socket.emit('whois', `No such user: ${target}`);
      return;
    }
    if (!onlineUsers.has(targetUser.username)) {
      socket.emit('whois', `${targetUser.username} is not online`);
      return;
    }
    const info = `${targetUser.username} | Aldur/Age: ${targetUser.age || '?'} | Gender/Kyn: ${targetUser.sex || '?'} | Kynþáttur/Race: ${targetUser.race || '?'} | Online`;
    socket.emit('whois', info);
  });

  socket.on('getHistory', (room) => {
    if (!db.rooms.includes(room)) return;
    const history = db.messages.filter(m => m.room === room || m.type === 'pm').slice(-200);
    socket.emit('history', history);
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
  console.log(`Retro IRC chat running at ${BASE_URL}`);
  console.log(`Admin users (JSON): ${BASE_URL}/admin/users`);
});
