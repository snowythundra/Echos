// Echos — servidor auto-hospedável
// Stack: Node.js + Express + Socket.io + SQLite (node:sqlite, nativo do Node 22.5+,
// sem compilação nativa — funciona no Windows sem Visual Studio / build tools).
// Banco: data/echos.db (SQLite, TUDO persistido: usuários, servidores, canais, mensagens).
// Rode com: npm install && npm start  ->  http://localhost:3000

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'echos-dev-secret-TROQUE-ISSO';
if (!process.env.JWT_SECRET) {
  console.warn('[AVISO] JWT_SECRET não definido. Usando segredo padrão de desenvolvimento.');
  console.warn('         Defina JWT_SECRET como variável de ambiente em produção.');
}

// ---------------------------------------------------------------------------
// Banco de dados (SQLite)
// ---------------------------------------------------------------------------
const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'echos.db'));
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    title TEXT NOT NULL DEFAULT 'Disponível',
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online','offline','ausente')),
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS servers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'text' CHECK (type IN ('text','voice')),
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_id, id);
  CREATE INDEX IF NOT EXISTS idx_channels_server ON channels(server_id, position);
`);

// ---------------------------------------------------------------------------
// Limpeza do seed antigo (só se o banco já existir de uma versão anterior):
// apaga os membros falsos, as mensagens deles e os servidores Clube lunar /
// Estúdio, para o Echos começar zerado. Contas reais de amigos não são tocadas.
// ---------------------------------------------------------------------------
function cleanupLegacySeed() {
  try {
    const legacyUsers = ['lia', 'rafa', 'bia', 'caio', 'jo', 'dani', 'nina'];
    for (const u of legacyUsers) {
      const row = db.prepare('SELECT id FROM users WHERE username = ?').get(u);
      if (row) {
        db.prepare('DELETE FROM messages WHERE user_id = ?').run(row.id);
        db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
      }
    }
    for (const name of ['Clube lunar', 'Estúdio']) {
      const row = db.prepare('SELECT id FROM servers WHERE name = ?').get(name);
      if (row) db.prepare('DELETE FROM servers WHERE id = ?').run(row.id); // canais e mensagens caem junto (CASCADE)
    }
    // Mensagens antigas do seed no #geral que sobraram sem autor legado:
    db.prepare("DELETE FROM messages WHERE content LIKE '%Que tal usar o canal #projetos%' OR content LIKE '%Tô finalizando umas ilustrações%' OR content LIKE '%Alguém anima uma call%' OR content LIKE '%Posso levar os rascunhos da identidade%' OR content LIKE '%Fechado, vejo vocês lá%'").run();
  } catch (e) {
    console.warn('[cleanup] Não consegui limpar o seed antigo:', e.message);
  }
}
cleanupLegacySeed();

// ---------------------------------------------------------------------------
// Seed (só na primeira execução, quando o banco está vazio)
// Começa ZERADO: só a conta admin, só o servidor Echos, canais vazios,
// sem membros falsos e sem mensagens. Seus amigos criam as próprias contas.
// ---------------------------------------------------------------------------
function seed() {
  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount > 0) return; // já existe banco com dados: não reseed

  const insertUser = db.prepare(
    'INSERT INTO users (username, display_name, password_hash, role, title, status) VALUES (?,?,?,?,?,?)'
  );
  const hash = (pw) => bcrypt.hashSync(pw, 10);

  // Admin: pode ser criado via variáveis de ambiente ADMIN_USER / ADMIN_PASS.
  const adminUser = process.env.ADMIN_USER || 'admin';
  const adminPass = process.env.ADMIN_PASS || 'admin123';
  insertUser.run(adminUser, 'Administrador', hash(adminPass), 'admin', 'Administrador', 'online');
  console.log(`[seed] Conta admin criada: usuário "${adminUser}" (troque a senha depois do primeiro login!)`);

  const insertServer = db.prepare('INSERT INTO servers (name, description) VALUES (?,?)');
  const echosId = insertServer.run('Echos', 'Comunidade criativa').lastInsertRowid;

  const insertChannel = db.prepare(
    'INSERT INTO channels (server_id, name, type, position) VALUES (?,?,?,?)'
  );
  const ch = (serverId, name, type, pos) =>
    insertChannel.run(serverId, name, type, pos).lastInsertRowid;

  ch(echosId, 'geral', 'text', 1);
  ch(echosId, 'avisos', 'text', 2);
  ch(echosId, 'projetos', 'text', 3);
  ch(echosId, 'fora-de-órbita', 'text', 4);
  ch(echosId, 'Sala de encontro', 'voice', 5);
  ch(echosId, 'Modo foco', 'voice', 6);

  console.log('[seed] Banco criado zerado: só o servidor Echos, canais vazios, sem membros falsos.');
}
seed();
// Ao ligar o servidor ninguém está conectado de verdade ainda: zera os status
// que ficaram como 'online' de uma sessão anterior (PC desligado, aba fechada,
// servidor parado). Quem conectar de novo volta a 'online' pelo Socket.io.
db.prepare("UPDATE users SET status = 'offline'").run();

// ---------------------------------------------------------------------------
// Helpers de auth
// ---------------------------------------------------------------------------
function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}
function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id, username: row.username, display_name: row.display_name,
    role: row.role, title: row.title, status: row.status, created_at: row.created_at,
  };
}
function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Não autenticado. Faça login.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
  }
}
function adminMiddleware(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas administradores podem fazer isso.' });
  }
  next();
}
function cleanChannelName(raw) {
  return String(raw || '').trim().replace(/^#+/, '').replace(/\s+/g, '-').toLowerCase().slice(0, 32);
}

// ---------------------------------------------------------------------------
// App Express + API REST
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'echos' }));

// --- Auth ---
app.post('/api/register', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const displayName = String(req.body.display_name || username).trim() || username;
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_.-]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'Usuário inválido: 3 a 20 caracteres (letras, números, _ . -).' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'A senha precisa ter pelo menos 4 caracteres.' });
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) return res.status(409).json({ error: 'Esse nome de usuário já existe.' });
  const info = db.prepare(
    'INSERT INTO users (username, display_name, password_hash, role, title, status) VALUES (?,?,?,?,\'Disponível\',\'online\')'
  ).run(username, displayName, bcrypt.hashSync(password, 10), 'user');
  const user = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid));
  res.status(201).json({ user, token: signToken(user) });
});

app.post('/api/login', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  }
  db.prepare("UPDATE users SET status = 'online' WHERE id = ?").run(row.id);
  const user = publicUser(row);
  user.status = 'online';
  res.json({ user, token: signToken(user) });
});

app.get('/api/me', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!row) return res.status(401).json({ error: 'Usuário não encontrado.' });
  res.json({ user: publicUser(row) });
});

// Trocar a própria senha (use para trocar a senha do admin!)
app.post('/api/change-password', authMiddleware, (req, res) => {
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!row || !bcrypt.compareSync(current, row.password_hash)) {
    return res.status(401).json({ error: 'Senha atual incorreta.' });
  }
  if (next.length < 4) return res.status(400).json({ error: 'A nova senha precisa ter pelo menos 4 caracteres.' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), row.id);
  res.json({ ok: true });
});

// --- Servidores ---
app.get('/api/servers', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM servers ORDER BY id').all());
});

app.patch('/api/servers/:id', authMiddleware, adminMiddleware, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Nome do servidor não pode ficar vazio.' });
  const info = db.prepare('UPDATE servers SET name = ? WHERE id = ?').run(name, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Servidor não encontrado.' });
  res.json(db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id));
});

// Criar servidor (admin) — já vem com canais padrão, igual aos servidores iniciais.
app.post('/api/servers', authMiddleware, adminMiddleware, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  const description = String(req.body.description || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'Nome do servidor não pode ficar vazio.' });
  const info = db.prepare('INSERT INTO servers (name, description) VALUES (?,?)').run(name, description);
  const serverId = info.lastInsertRowid;
  const insertChannel = db.prepare(
    'INSERT INTO channels (server_id, name, type, position) VALUES (?,?,?,?)'
  );
  insertChannel.run(serverId, 'geral', 'text', 1);
  insertChannel.run(serverId, 'bate-papo', 'text', 2);
  insertChannel.run(serverId, 'Sala de encontro', 'voice', 3);
  res.status(201).json(db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId));
});

// --- Canais ---
app.get('/api/servers/:id/channels', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT * FROM channels WHERE server_id = ? ORDER BY position, id').all(req.params.id));
});

app.post('/api/servers/:id/channels', authMiddleware, adminMiddleware, (req, res) => {
  const server = db.prepare('SELECT id FROM servers WHERE id = ?').get(req.params.id);
  if (!server) return res.status(404).json({ error: 'Servidor não encontrado.' });
  const name = cleanChannelName(req.body.name);
  const type = req.body.type === 'voice' ? 'voice' : 'text';
  if (!name) return res.status(400).json({ error: 'Nome do canal inválido.' });
  const max = db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM channels WHERE server_id = ?').get(req.params.id).m;
  const info = db.prepare('INSERT INTO channels (server_id, name, type, position) VALUES (?,?,?,?)')
    .run(req.params.id, name, type, max + 1);
  res.status(201).json(db.prepare('SELECT * FROM channels WHERE id = ?').get(info.lastInsertRowid));
});

app.patch('/api/channels/:id', authMiddleware, adminMiddleware, (req, res) => {
  const current = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!current) return res.status(404).json({ error: 'Canal não encontrado.' });
  const name = req.body.name !== undefined ? cleanChannelName(req.body.name) : current.name;
  const type = req.body.type === 'voice' || req.body.type === 'text' ? req.body.type : current.type;
  if (!name) return res.status(400).json({ error: 'Nome do canal inválido.' });
  db.prepare('UPDATE channels SET name = ?, type = ? WHERE id = ?').run(name, type, req.params.id);
  res.json(db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id));
});

app.delete('/api/channels/:id', authMiddleware, adminMiddleware, (req, res) => {
  const info = db.prepare('DELETE FROM channels WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Canal não encontrado.' });
  res.json({ ok: true });
});

// --- Mensagens ---
app.get('/api/channels/:id/messages', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.channel_id, m.content, m.created_at,
           u.id AS user_id, u.username, u.display_name, u.role
    FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.channel_id = ? ORDER BY m.id ASC LIMIT 200
  `).all(req.params.id);
  res.json(rows);
});

app.post('/api/channels/:id/messages', authMiddleware, (req, res) => {
  const content = String(req.body.content || '').trim();
  if (!content || content.length > 2000) {
    return res.status(400).json({ error: 'Mensagem vazia ou muito longa.' });
  }
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!channel || channel.type !== 'text') {
    return res.status(404).json({ error: 'Canal de texto não encontrado.' });
  }
  const info = db.prepare('INSERT INTO messages (channel_id, user_id, content) VALUES (?,?,?)')
    .run(req.params.id, req.user.id, content);
  const msg = db.prepare(`
    SELECT m.id, m.channel_id, m.content, m.created_at,
           u.id AS user_id, u.username, u.display_name, u.role
    FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `).get(info.lastInsertRowid);
  io.to(`channel:${req.params.id}`).emit('chat:message', msg);
  res.status(201).json(msg);
});

// --- Membros ---
app.get('/api/members', authMiddleware, (req, res) => {
  res.json(db.prepare('SELECT id, username, display_name, role, title, status, created_at FROM users ORDER BY display_name').all());
});

// ---------------------------------------------------------------------------
// Socket.io — chat em tempo real + sinalização de voz (WebRTC)
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });

io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  if (!token) return next(new Error('sem token'));
  try {
    socket.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    next(new Error('token inválido'));
  }
});

// voiceParticipants: channelId -> Map(socketId -> {socketId, userId, username, displayName, muted})
const voiceParticipants = new Map();
function participantsList(channelId) {
  return [...(voiceParticipants.get(String(channelId)) || new Map()).values()];
}
function broadcastParticipants(channelId) {
  // BUG corrigido: antes só quem JÁ estava na call recebia a lista.
  // Quem estava só no chat não via quem estava na sala. Agora vai pra todo mundo.
  io.emit('voice:participants', {
    channelId: Number(channelId), participants: participantsList(channelId),
  });
}
// Quem está compartilhando tela em cada canal: channelId -> {socketId, displayName}
const screenSharers = new Map();
// Quem está com a câmera ligada em cada canal: channelId -> Map(socketId -> {socketId, userId, displayName})
// Só em memória, nada salvo no banco.
const cameraSharers = new Map();
function leaveVoice(socket) {
  const vc = socket.data.voiceChannelId;
  if (!vc) return;
  if (cameraSharers.get(String(vc))?.has(socket.id)) {
    cameraSharers.get(String(vc)).delete(socket.id);
    io.emit('voice:camera-stopped', { channelId: Number(vc), socketId: socket.id });
  }
  if (screenSharers.get(String(vc))?.socketId === socket.id) {
    screenSharers.delete(String(vc));
    io.emit('voice:screen-stopped', { channelId: Number(vc), socketId: socket.id });
  }
  const map = voiceParticipants.get(String(vc));
  if (map) {
    map.delete(socket.id);
    if (map.size === 0) voiceParticipants.delete(String(vc));
  }
  socket.leave(`voice:${vc}`);
  socket.to(`voice:${vc}`).emit('voice:user-left', { socketId: socket.id, userId: socket.user.id });
  socket.data.voiceChannelId = null;
  broadcastParticipants(vc);
}

// --- Presença em tempo real ---
// onlineSockets: userId -> Set(socketId). Um usuário só sai de 'online' quando
// TODAS as abas/janelas dele desconectarem. Sem isso, fechar a conta deixava
// a pessoa como "Disponível" para sempre.
const onlineSockets = new Map();
function getMembers() {
  return db.prepare('SELECT id, username, display_name, role, title, status, created_at FROM users ORDER BY display_name').all();
}
function broadcastMembers() {
  io.emit('members:updated', getMembers());
}

io.on('connection', (socket) => {
  socket.data.voiceChannelId = null;

  // Entrou: marca online no banco e avisa TODO MUNDO na hora.
  if (!onlineSockets.has(socket.user.id)) onlineSockets.set(socket.user.id, new Set());
  const mySockets = onlineSockets.get(socket.user.id);
  const wasOnline = mySockets.size > 0;
  mySockets.add(socket.id);
  if (!wasOnline) {
    db.prepare("UPDATE users SET status = 'online' WHERE id = ?").run(socket.user.id);
    broadcastMembers();
  }
  // Quem acabou de conectar precisa saber quem já está em cada sala de voz,
  // senão a lista de participantes aparece vazia até alguém entrar/sair.
  for (const [cid, map] of voiceParticipants) {
    if (map.size) socket.emit('voice:participants', { channelId: Number(cid), participants: [...map.values()] });
  }
  for (const [cid, sharer] of screenSharers) {
    socket.emit('voice:screen-started', { channelId: Number(cid), socketId: sharer.socketId, userId: sharer.userId, displayName: sharer.displayName });
  }
  for (const [cid, map] of cameraSharers) {
    for (const cam of map.values()) {
      socket.emit('voice:camera-started', { channelId: Number(cid), socketId: cam.socketId, userId: cam.userId, displayName: cam.displayName });
    }
  }

  socket.on('join-channel', ({ channelId }) => {
    if (socket.data.textChannelId) socket.leave(`channel:${socket.data.textChannelId}`);
    socket.data.textChannelId = channelId;
    socket.join(`channel:${channelId}`);
  });

  socket.on('chat:message', ({ channelId, content }) => {
    const text = String(content || '').trim();
    if (!text || text.length > 2000) return;
    const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
    if (!channel || channel.type !== 'text') return;
    const info = db.prepare('INSERT INTO messages (channel_id, user_id, content) VALUES (?,?,?)')
      .run(channelId, socket.user.id, text);
    const msg = db.prepare(`
      SELECT m.id, m.channel_id, m.content, m.created_at,
             u.id AS user_id, u.username, u.display_name, u.role
      FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?
    `).get(info.lastInsertRowid);
    io.to(`channel:${channelId}`).emit('chat:message', msg);
  });

  socket.on('voice:join', ({ channelId }) => {
    const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
    if (!channel || channel.type !== 'voice') return;
    leaveVoice(socket);
    socket.data.voiceChannelId = String(channelId);
    socket.join(`voice:${channelId}`);
    if (!voiceParticipants.has(String(channelId))) voiceParticipants.set(String(channelId), new Map());
    const me = {
      socketId: socket.id, userId: socket.user.id,
      username: socket.user.username, displayName: socket.user.display_name, muted: false,
    };
    const others = participantsList(channelId);
    voiceParticipants.get(String(channelId)).set(socket.id, me);
    // Para quem entrou: quem já estava lá (para iniciar as conexões WebRTC)
    socket.emit('voice:peers', { channelId: Number(channelId), peers: others });
    // Para quem já estava: avisa que chegou alguém (eles aguardam a oferta dele)
    socket.to(`voice:${channelId}`).emit('voice:user-joined', me);
    broadcastParticipants(channelId);
  });

  socket.on('voice:leave', () => leaveVoice(socket));

  // Sinalização WebRTC: repassa oferta/resposta/candidato ICE para o peer de destino.
  socket.on('voice:signal', ({ to, signal }) => {
    if (!to || !signal) return;
    io.to(to).emit('voice:signal', { from: socket.id, signal });
  });

  socket.on('voice:muted', ({ muted }) => {
    const vc = socket.data.voiceChannelId;
    if (!vc) return;
    const map = voiceParticipants.get(String(vc));
    if (map && map.has(socket.id)) map.get(socket.id).muted = !!muted;
    broadcastParticipants(vc);
  });

  socket.on('voice:speaking', ({ speaking }) => {
    const vc = socket.data.voiceChannelId;
    if (!vc) return;
    socket.to(`voice:${vc}`).emit('voice:speaking', {
      socketId: socket.id, userId: socket.user.id, speaking: !!speaking,
    });
  });

  // Compartilhamento de tela: avisa TODO MUNDO (não só quem está na call),
  // pra quem está só no chat saber que tem tela rolando e entrar na sala pra ver.
  // O vídeo em si vai pelo WebRTC (ontrack do outro lado) — só chega em quem
  // está na mesma call, por isso quem não entrou na call vê a tela preta.
  socket.on('voice:screen-started', () => {
    const vc = socket.data.voiceChannelId;
    if (!vc) return;
    screenSharers.set(String(vc), { socketId: socket.id, userId: socket.user.id, displayName: socket.user.display_name });
    io.emit('voice:screen-started', {
      channelId: Number(vc), socketId: socket.id, userId: socket.user.id, displayName: socket.user.display_name,
    });
  });
  socket.on('voice:screen-stopped', () => {
    const vc = socket.data.voiceChannelId;
    if (vc) screenSharers.delete(String(vc));
    if (!vc) return;
    io.emit('voice:screen-stopped', { channelId: Number(vc), socketId: socket.id });
  });

  // Câmeras: igual ao compartilhamento de tela — avisa todo mundo, sem salvar no banco.
  socket.on('voice:camera-started', () => {
    const vc = socket.data.voiceChannelId;
    if (!vc) return;
    if (!cameraSharers.has(String(vc))) cameraSharers.set(String(vc), new Map());
    cameraSharers.get(String(vc)).set(socket.id, { socketId: socket.id, userId: socket.user.id, displayName: socket.user.display_name });
    io.emit('voice:camera-started', {
      channelId: Number(vc), socketId: socket.id, userId: socket.user.id, displayName: socket.user.display_name,
    });
  });
  socket.on('voice:camera-stopped', () => {
    const vc = socket.data.voiceChannelId;
    if (vc) cameraSharers.get(String(vc))?.delete(socket.id);
    if (!vc) return;
    io.emit('voice:camera-stopped', { channelId: Number(vc), socketId: socket.id });
  });

  socket.on('disconnect', () => {
    leaveVoice(socket);
    // Saiu: se não sobrou nenhuma aba dele conectada, marca offline e avisa todo mundo.
    const set = onlineSockets.get(socket.user.id);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        onlineSockets.delete(socket.user.id);
        db.prepare("UPDATE users SET status = 'offline' WHERE id = ?").run(socket.user.id);
        broadcastMembers();
      }
    }
  });
});

// ---------------------------------------------------------------------------
server.listen(PORT, () => {
  console.log(`\n  🎙️  Echos rodando em http://localhost:${PORT}`);
  console.log(`     Banco de dados: ${path.join(DATA_DIR, 'echos.db')}`);
  console.log(`     Login admin: ${process.env.ADMIN_USER || 'admin'} / ${process.env.ADMIN_PASS || 'admin123'} (troque a senha!)\n`);
});
