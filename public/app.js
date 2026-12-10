// Echos — frontend
// Chat via Socket.io + REST, voz real via WebRTC mesh (áudio) com sinalização Socket.io.

const $ = (id) => document.getElementById(id);
const AVATAR_COLORS = [
  ['#8b5cf6', '#ec4899'], ['#10b981', '#06b6d4'], ['#f59e0b', '#ef4444'],
  ['#6366f1', '#8b5cf6'], ['#ec4899', '#f59e0b'], ['#06b6d4', '#3b82f6'],
  ['#f43f5e', '#8b5cf6'], ['#14b8a6', '#84cc16'],
];
function avatarColor(name) {
  let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) % 997;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
function avatarStyle(name) {
  const [a, b] = avatarColor(name);
  return `background: linear-gradient(135deg, ${a}, ${b})`;
}
function initials(name) { return String(name || '?').trim().charAt(0).toUpperCase(); }
function fmtTime(iso) {
  const d = new Date(iso.replace(' ', 'T'));
  return isNaN(d) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// Estado + API
// ---------------------------------------------------------------------------
let token = localStorage.getItem('echos_token') || '';
let me = null;
let servers = [];
let currentServer = null;
let channels = [];
let currentChannel = null;
let members = [];
let socket = null;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Erro ' + res.status);
  return data;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('display-name-field').classList.toggle('hidden', mode !== 'register');
  $('auth-password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  document.querySelector('#auth-form .btn-primary').textContent =
    mode === 'register' ? 'Criar conta e entrar' : 'Entrar no Echos';
}
$('tab-login').onclick = () => setAuthMode('login');
$('tab-register').onclick = () => setAuthMode('register');

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('auth-error').classList.add('hidden');
  const username = $('auth-username').value.trim();
  const password = $('auth-password').value;
  try {
    const data = authMode === 'register'
      ? await api('/api/register', { method: 'POST', body: JSON.stringify({ username, display_name: $('auth-display-name').value.trim() || username, password }) })
      : await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    token = data.token; me = data.user;
    localStorage.setItem('echos_token', token);
    await enterApp();
  } catch (err) {
    const el = $('auth-error');
    el.textContent = err.message; el.classList.remove('hidden');
  }
});

$('btn-logout').onclick = () => {
  localStorage.removeItem('echos_token'); token = ''; me = null;
  if (socket) socket.disconnect();
  leaveVoice(true);
  $('app').classList.add('hidden'); $('auth-screen').classList.remove('hidden');
  $('auth-password').value = '';
};

$('btn-change-password').onclick = async () => {
  const current = prompt('Digite sua senha atual:');
  if (current === null) return;
  const next = prompt('Digite a NOVA senha:');
  if (next === null || !next) return;
  try {
    await api('/api/change-password', { method: 'POST', body: JSON.stringify({ current_password: current, new_password: next }) });
    alert('Senha trocada com sucesso! ✅');
  } catch (err) { alert('Não consegui trocar a senha: ' + err.message); }
};

// ---------------------------------------------------------------------------
// App principal
// ---------------------------------------------------------------------------
async function enterApp() {
  $('auth-screen').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('me-name').textContent = me.display_name;
  $('me-avatar').textContent = initials(me.display_name);
  $('me-avatar').style.cssText = avatarStyle(me.display_name);
  connectSocket();
  await loadServers();
  await loadMembers();
  applyAdminUI();
}

function applyAdminUI() {
  const isAdmin = me && me.role === 'admin';
  $('add-text-channel').classList.toggle('hidden', !isAdmin);
  $('add-voice-channel').classList.toggle('hidden', !isAdmin);
  $('edit-server-btn').classList.toggle('hidden', !isAdmin);
  $('add-server-btn').classList.toggle('hidden', !isAdmin);
}

async function loadServers() {
  servers = await api('/api/servers');
  const list = $('server-list');
  list.innerHTML = '';
  servers.forEach((s) => {
    const b = document.createElement('button');
    b.className = 'server-pill' + (currentServer && currentServer.id === s.id ? ' active' : '');
    b.innerHTML = `<img class="server-icon-img" src="logo.svg" alt="">${esc(s.name)}`;
    b.onclick = () => selectServer(s.id);
    list.appendChild(b);
  });
  if (!currentServer && servers.length) await selectServer(servers[0].id);
  else if (currentServer) {
    currentServer = servers.find((s) => s.id === currentServer.id) || servers[0];
    $('server-name').textContent = currentServer.name;
    $('current-server-desc').textContent = currentServer.description || '';
  }
}

async function selectServer(id) {
  leaveVoice(true);
  currentServer = servers.find((s) => s.id === id);
  if (!currentServer) return;
  $('server-name').textContent = currentServer.name;
  $('current-server-desc').textContent = currentServer.description || '';
  document.querySelectorAll('.server-pill').forEach((el, i) => el.classList.toggle('active', servers[i].id === id));
  channels = await api(`/api/servers/${id}/channels`);
  renderChannels();
  const firstText = channels.find((c) => c.type === 'text');
  if (firstText) await selectChannel(firstText.id);
}

function renderChannels() {
  const textBox = $('text-channels'); const voiceBox = $('voice-channels');
  textBox.innerHTML = ''; voiceBox.innerHTML = '';
  const isAdmin = me && me.role === 'admin';

  channels.filter((c) => c.type === 'text').forEach((c) => {
    const b = document.createElement('button');
    b.className = 'channel' + (currentChannel && currentChannel.id === c.id ? ' active' : '');
    b.innerHTML = `<span class="hash">#</span><span class="chan-name">${esc(c.name)}</span>` +
      (isAdmin ? `<span class="chan-actions"><button data-act="edit" title="Renomear canal">✏️</button><button data-act="del" class="del" title="Excluir canal">🗑️</button></span>` : '');
    b.onclick = (e) => {
      const act = e.target.closest('[data-act]');
      if (act) { e.stopPropagation(); return act.dataset.act === 'edit' ? renameChannel(c) : deleteChannel(c); }
      selectChannel(c.id);
    };
    textBox.appendChild(b);
  });

  channels.filter((c) => c.type === 'voice').forEach((c) => {
    const wrap = document.createElement('div');
    const b = document.createElement('button');
    b.className = 'channel' + (voice.channelId === c.id ? ' active' : '');
    b.innerHTML = `<span>🔊</span><span class="chan-name">${esc(c.name)}</span>` +
      (isAdmin ? `<span class="chan-actions"><button data-act="edit" title="Renomear canal">✏️</button><button data-act="del" class="del" title="Excluir canal">🗑️</button></span>` : '');
    b.onclick = (e) => {
      const act = e.target.closest('[data-act]');
      if (act) { e.stopPropagation(); return act.dataset.act === 'edit' ? renameChannel(c) : deleteChannel(c); }
      joinVoice(c);
    };
    wrap.appendChild(b);
    // Participantes da voz dentro do canal (como no Discord)
    const parts = participantsList.filter((p) => p.channelId === c.id);
    parts.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'voice-user' + (p.speaking ? ' speaking' : '');
      row.innerHTML = `<span class="mini-avatar" style="${avatarStyle(p.displayName)}">${initials(p.displayName)}</span>${esc(p.displayName)}${p.muted ? ' 🔇' : ''}`;
      wrap.appendChild(row);
    });
    voiceBox.appendChild(wrap);
  });
}

// --- Admin: canais e servidor ---
$('add-text-channel').onclick = () => createChannel('text');
$('add-voice-channel').onclick = () => createChannel('voice');
async function createChannel(type) {
  const name = prompt(`Nome do novo canal de ${type === 'voice' ? 'voz' : 'texto'}:`);
  if (!name) return;
  try {
    const c = await api(`/api/servers/${currentServer.id}/channels`, { method: 'POST', body: JSON.stringify({ name, type }) });
    channels.push(c); renderChannels();
    if (type === 'text') selectChannel(c.id);
  } catch (err) { alert('Não consegui criar o canal: ' + err.message); }
}
async function renameChannel(c) {
  const name = prompt('Novo nome do canal:', c.name);
  if (!name || name === c.name) return;
  try {
    const updated = await api(`/api/channels/${c.id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    channels = channels.map((x) => (x.id === c.id ? updated : x));
    if (currentChannel && currentChannel.id === c.id) { currentChannel = updated; $('channel-name').textContent = updated.name; }
    renderChannels();
  } catch (err) { alert('Não consegui renomear: ' + err.message); }
}
async function deleteChannel(c) {
  if (!confirm(`Excluir o canal "${c.name}"? As mensagens dele serão apagadas junto. Essa ação não tem volta.`)) return;
  try {
    await api(`/api/channels/${c.id}`, { method: 'DELETE' });
    if (voice.channelId === c.id) leaveVoice(true);
    channels = channels.filter((x) => x.id !== c.id);
    renderChannels();
    if (currentChannel && currentChannel.id === c.id) {
      const first = channels.find((x) => x.type === 'text');
      if (first) selectChannel(first.id);
    }
  } catch (err) { alert('Não consegui excluir: ' + err.message); }
}
$('edit-server-btn').onclick = async () => {
  const name = prompt('Novo nome do servidor:', currentServer.name);
  if (!name || name === currentServer.name) return;
  try {
    currentServer = await api(`/api/servers/${currentServer.id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    servers = servers.map((s) => (s.id === currentServer.id ? currentServer : s));
    $('server-name').textContent = currentServer.name;
    loadServers();
  } catch (err) { alert('Não consegui renomear o servidor: ' + err.message); }
};
$('add-server-btn').onclick = async () => {
  const name = prompt('Nome do novo servidor:');
  if (!name || !name.trim()) return;
  const description = prompt('Descrição do servidor (opcional):', '') || '';
  try {
    const created = await api('/api/servers', { method: 'POST', body: JSON.stringify({ name: name.trim(), description: description.trim() }) });
    servers.push(created);
    await loadServers();
    await selectServer(created.id);
  } catch (err) { alert('Não consegui criar o servidor: ' + err.message); }
};

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
async function selectChannel(id) {
  currentChannel = channels.find((c) => c.id === id);
  if (!currentChannel) return;
  showChatView(); // clicar num canal de texto volta pro chat; a call continua rodando
  $('channel-name').textContent = currentChannel.name;
  $('message-input').placeholder = `Enviar mensagem em #${currentChannel.name}`;
  $('welcome-banner').style.display = currentChannel.name === 'geral' ? '' : 'none';
  renderChannels();
  if (socket) socket.emit('join-channel', { channelId: id });
  const msgs = await api(`/api/channels/${id}/messages`);
  const box = $('messages');
  box.innerHTML = '';
  if (!msgs.length) {
    box.innerHTML = '<div class="empty-chat">Ainda não há mensagens aqui.<br>Seja o primeiro a falar! 👋</div>';
  }
  msgs.forEach((m) => appendMessage(m));
  box.scrollTop = box.scrollHeight;
}

function appendMessage(m) {
  const box = $('messages');
  // BUG corrigido: o aviso de "chat vazio" ficava na tela mesmo depois da
  // primeira mensagem chegar, e a mensagem aparecia lá embaixo dele.
  box.querySelector('.empty-chat')?.remove();
  const div = document.createElement('div');
  div.className = 'message';
  div.innerHTML = `<div class="avatar" style="${avatarStyle(m.display_name)}">${initials(m.display_name)}</div>
    <div class="msg-body">
      <div class="msg-head"><b>${esc(m.display_name)}</b>${m.role === 'admin' ? '<span class="mod">ADM</span>' : ''}<time>${fmtTime(m.created_at)}</time></div>
      <div class="msg-text">${esc(m.content)}</div>
    </div>`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function sendMessage() {
  const input = $('message-input');
  const text = input.value.trim();
  if (!text || !currentChannel) return;
  socket.emit('chat:message', { channelId: currentChannel.id, content: text });
  input.value = '';
}
$('send-btn').onclick = sendMessage;
$('message-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMessage(); });

// ---------------------------------------------------------------------------
// Tela da chamada (estilo Discord)
// O chat e a chamada são duas telas no mesmo lugar: clicar num canal de texto
// volta pro chat (a call continua rodando em segundo plano), clicar no canal
// de voz de novo abre a tela da chamada — sem reentrar no microfone.
// ---------------------------------------------------------------------------
let currentView = 'chat'; // 'chat' | 'call'
function showChatView() {
  currentView = 'chat';
  $('chat-view').classList.remove('hidden');
  $('call-view').classList.add('hidden');
}
function showCallView() {
  if (!voice.channelId) return; // sem call ativa não há tela de chamada pra mostrar
  currentView = 'call';
  $('chat-view').classList.add('hidden');
  $('call-view').classList.remove('hidden');
  $('call-channel-name').textContent = voice.channelName || 'Chamada';
  updateCallHeader();
  renderCallGrid();
  // BUG da câmera preta: o vídeo local era ligado enquanto a tela da chamada
  // estava escondida (ex: clicou na câmera na sidebar estando no chat). O
  // navegador não toca vídeo dentro de um elemento display:none, o play()
  // falhava e a prévia ficava preta mesmo com a câmera funcionando — por isso
  // na outra tela a câmera aparecia normal. Ao abrir a call, reanexa e dá
  // play de novo em todos os vídeos da grade.
  reattachCallVideos();
}
function reattachCallVideos() {
  if (voice.cameraOn && voice.cameraStream && socket) {
    setTileVideo(socket.id, me.display_name, voice.cameraStream, { muted: true });
  }
  for (const tile of cameraTiles.values()) {
    if (tile.video.srcObject && tile.video.paused) tile.video.play().catch(() => {});
  }
  const screenVideo = $('screen-video');
  if (screenVideo && screenVideo.srcObject && screenVideo.paused) screenVideo.play().catch(() => {});
}
function updateCallHeader() {
  const count = participantsList.filter((p) => p.channelId === voice.channelId).length;
  $('call-participant-count').textContent = count ? `${count} na chamada` : '';
}
$('btn-back-to-chat').onclick = () => showChatView();
$('btn-view-call').onclick = () => showCallView();
$('voice-panel-head').onclick = () => showCallView();

// ---------------------------------------------------------------------------
// Membros
// ---------------------------------------------------------------------------
async function loadMembers() {
  members = await api('/api/members');
  renderMembers();
}
function renderMembers() {
  const online = members.filter((m) => m.status === 'online');
  const away = members.filter((m) => m.status !== 'online');
  $('members-count').textContent = String(members.length).padStart(2, '0');
  const list = $('members-list');
  list.innerHTML = '';
  const group = (title, arr) => {
    if (!arr.length) return;
    const h = document.createElement('div');
    h.className = 'member-group'; h.textContent = title;
    list.appendChild(h);
    arr.forEach((m) => {
      const div = document.createElement('div');
      div.className = 'member' + (m.status === 'offline' ? ' offline' : '');
      div.innerHTML = `<div class="avatar" style="${avatarStyle(m.display_name)}">${initials(m.display_name)}<span class="status-dot ${m.status}"></span></div>
        <div><b>${esc(m.display_name)}</b><span>${esc(m.role === 'admin' ? 'Administrador' : m.title)}</span></div>`;
      list.appendChild(div);
    });
  };
  group(`ONLINE · ${online.length}`, online);
  group(`OFFLINE OU AUSENTE · ${away.length}`, away);
}
$('btn-toggle-members').onclick = () => $('members-panel').classList.toggle('open');

// ---------------------------------------------------------------------------
// Socket.io
// ---------------------------------------------------------------------------
function connectSocket() {
  socket = io({ auth: { token } });
  socket.on('connect', () => loadMembers());
  socket.on('chat:message', (m) => {
    if (currentChannel && m.channel_id === currentChannel.id) appendMessage(m);
  });
  // Lista de membros em tempo real: alguém criou conta / entrou / saiu,
  // o servidor avisa todo mundo e a lista atualiza sem precisar dar F5.
  socket.on('members:updated', (list) => {
    members = list;
    renderMembers();
  });
  socket.on('voice:peers', ({ peers }) => onVoicePeers(peers));
  socket.on('voice:user-joined', (peer) => onVoiceUserJoined(peer));
  socket.on('voice:user-left', ({ socketId }) => removePeer(socketId));
  socket.on('voice:signal', ({ from, signal }) => onVoiceSignal(from, signal));
  socket.on('voice:participants', ({ channelId, participants }) => {
    // BUG corrigido: antes substituía a lista inteira pela desse canal,
    // apagando quem estava nos outros canais. Agora mescla por canal.
    participantsList = participantsList.filter((p) => p.channelId !== channelId);
    participantsList.push(...participants.map((p) => ({ ...p, channelId })));
    renderChannels();
    renderVoicePanel();
    renderCallGrid();
  });
  socket.on('voice:speaking', ({ socketId, speaking }) => {
    const p = participantsList.find((x) => x.socketId === socketId);
    if (p) { p.speaking = speaking; renderChannels(); renderVoicePanel(); }
    cameraTiles.get(socketId)?.el.classList.toggle('speaking', !!speaking);
  });
  socket.on('voice:screen-started', ({ channelId, socketId, displayName }) => {
    screenSharerId = socketId;
    screenSharerName = displayName;
    // Quem NÃO está na call não recebe o vídeo pelo WebRTC — por isso a tela
    // ficava preta. Agora avisa isso em vez de mostrar um vídeo preto.
    if (voice.channelId !== channelId) {
      $('screen-share-label').textContent = `Tela de ${displayName} — entra na call pra assistir`;
      $('screen-share-stage').classList.remove('hidden');
      return;
    }
    $('screen-share-label').textContent = `Tela de ${displayName}`;
    $('screen-share-stage').classList.remove('hidden');
    // A tela é um tile da mesma grade da chamada — não há aba pra trocar.
    // E nunca arranca ninguém do chat: quem está no chat só vê a tela ao abrir a call.
  });
  socket.on('voice:screen-stopped', () => {
    screenSharerId = null;
    hideScreenStage();
  });
  socket.on('voice:camera-started', ({ socketId, displayName }) => {
    // O vídeo da câmera chega via ontrack; aqui só garantimos que o tile
    // (avatar) da pessoa já exista na grade.
    ensureParticipantTile(socketId, displayName);
  });
  socket.on('voice:camera-stopped', ({ socketId }) => {
    // A câmera desligou: o tile volta a ser só avatar + nome.
    clearTileVideo(socketId);
  });
  socket.on('connect_error', () => {
    // Token inválido/expirado: volta pro login
    if (token) { localStorage.removeItem('echos_token'); location.reload(); }
  });
}

// ---------------------------------------------------------------------------
// Voz — WebRTC mesh (áudio de verdade entre os participantes)
// ---------------------------------------------------------------------------
let participantsList = []; // {socketId, userId, username, displayName, muted, speaking, channelId}
let screenSharerId = null;
let screenSharerName = '';
const voice = { channelId: null, channelName: '', stream: null, peers: new Map(), muted: false, deafened: false, timer: null, seconds: 0, analyser: null, speaking: false, speakCheck: null, screenStream: null, screenSenders: new Map(), sharingScreen: false, cameraStream: null, cameraSenders: new Map(), cameraOn: false };
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

async function joinVoice(channel) {
  // Já estou nessa call: só abre a tela da chamada, sem reentrar no microfone.
  if (voice.channelId === channel.id) { showCallView(); renderChannels(); return; }
  leaveVoice(true);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (err) {
    alert('Não consegui acessar seu microfone. Permita o acesso ao microfone no navegador e tente de novo.\n(' + err.message + ')');
    return;
  }
  voice.stream = stream;
  voice.channelId = channel.id;
  voice.channelName = channel.name;
  voice.muted = false; voice.seconds = 0;
  $('voice-panel').classList.remove('hidden');
  $('voice-panel-name').textContent = channel.name;
  $('btn-mute').textContent = '🎙️'; $('btn-mute').classList.remove('off');
  $('btn-deafen').textContent = '🔊'; $('btn-deafen').classList.remove('off');
  clearInterval(voice.timer);
  voice.timer = setInterval(() => {
    voice.seconds++;
    const t = String(Math.floor(voice.seconds / 60)).padStart(2, '0') + ':' + String(voice.seconds % 60).padStart(2, '0');
    $('voice-timer').textContent = t;
    $('call-timer').textContent = t;
  }, 1000);
  startSpeakingDetection();
  socket.emit('voice:join', { channelId: channel.id });
  if (screenSharerId && screenSharerName) $('screen-share-label').textContent = `Tela de ${screenSharerName}`;
  renderChannels();
  renderCallGrid();
  showCallView();
}

function leaveVoice(silent) {
  if (voice.sharingScreen) stopScreenShare(true);
  if (voice.cameraOn) stopCamera(true);
  if (voice.timer) clearInterval(voice.timer);
  if (voice.speakCheck) clearInterval(voice.speakCheck);
  for (const pc of voice.peers.values()) pc.close();
  voice.peers.clear();
  document.querySelectorAll('#remote-audios audio').forEach((a) => a.remove());
  hideScreenStage();
  clearCallGrid();
  if (voice.stream) voice.stream.getTracks().forEach((t) => t.stop());
  voice.stream = null; voice.channelId = null; voice.channelName = ''; voice.muted = false; voice.deafened = false;
  if (!silent && socket) socket.emit('voice:leave');
  $('voice-panel').classList.add('hidden');
  participantsList = participantsList.filter((p) => p.socketId !== socket?.id);
  renderChannels(); renderVoicePanel();
  showChatView();
}

function renderVoicePanel() {
  const box = $('voice-participants');
  if (!box) return;
  box.innerHTML = '';
  participantsList.forEach((p) => {
    const div = document.createElement('div');
    div.className = 'voice-participant' + (p.speaking ? ' speaking' : '');
    div.innerHTML = `<span class="mini-avatar" style="${avatarStyle(p.displayName)}">${initials(p.displayName)}</span>${esc(p.displayName)}<span class="muted-tag">${p.muted ? '🔇' : ''}</span>`;
    box.appendChild(div);
  });
  updateCallHeader();
  // Mantém os tiles da grade sincronizados com quem está falando / mutado.
  for (const p of participantsList) {
    const tile = cameraTiles.get(p.socketId);
    if (tile) {
      tile.el.classList.toggle('speaking', !!p.speaking);
      tile.nameEl.textContent = p.displayName + (p.muted ? ' 🔇' : '');
    }
  }
}

// Controles da call — as mesmas funções servem pro painel da sidebar e pros
// botões da tela da chamada.
function syncCallButtons() {
  $('btn-mute').textContent = voice.muted ? '🔇' : '🎙️';
  $('btn-mute').classList.toggle('off', voice.muted);
  $('btn-call-mute').textContent = voice.muted ? '🔇' : '🎙️';
  $('btn-call-mute').classList.toggle('off', voice.muted);
  $('btn-deafen').textContent = voice.deafened ? '🔇' : '🔊';
  $('btn-deafen').classList.toggle('off', voice.deafened);
  $('btn-call-deafen').textContent = voice.deafened ? '🔇' : '🔊';
  $('btn-call-deafen').classList.toggle('off', voice.deafened);
  $('btn-camera').classList.toggle('sharing', voice.cameraOn);
  $('btn-call-camera').classList.toggle('sharing', voice.cameraOn);
  $('btn-share-screen').classList.toggle('sharing', voice.sharingScreen);
  $('btn-call-share-screen').classList.toggle('sharing', voice.sharingScreen);
}
function toggleMute() {
  if (!voice.stream) return;
  voice.muted = !voice.muted;
  voice.stream.getAudioTracks().forEach((t) => { t.enabled = !voice.muted; });
  syncCallButtons();
  socket.emit('voice:muted', { muted: voice.muted });
}
function toggleDeafen() {
  voice.deafened = !voice.deafened;
  document.querySelectorAll('#remote-audios audio').forEach((a) => { a.muted = voice.deafened; });
  syncCallButtons();
}
$('btn-leave-voice').onclick = () => leaveVoice(false);
$('btn-call-leave').onclick = () => leaveVoice(false);
$('btn-mute').onclick = toggleMute;
$('btn-call-mute').onclick = toggleMute;
$('btn-deafen').onclick = toggleDeafen;
$('btn-call-deafen').onclick = toggleDeafen;
$('btn-camera').onclick = toggleCamera;
$('btn-call-camera').onclick = toggleCamera;
$('btn-share-screen').onclick = toggleScreenShare;
$('btn-call-share-screen').onclick = toggleScreenShare;
function toggleScreenShare() {
  if (voice.sharingScreen) stopScreenShare(false);
  else startScreenShare();
}

// --- Compartilhamento de tela (WebRTC, de verdade) ---
function hideScreenStage() {
  const video = $('screen-video');
  if (video) video.srcObject = null;
  $('screen-share-stage').classList.add('hidden');
}
$('btn-stop-viewing-screen').onclick = () => hideScreenStage();

async function startScreenShare() {
  if (!voice.channelId) { alert('Entra num canal de voz primeiro, depois compartilha a tela.'); return; }
  let stream;
  try {
    // O navegador abre o seletor: tela inteira, uma janela ou uma aba do Chrome.
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (err) {
    if (err && err.name !== 'NotAllowedError') alert('Não consegui compartilhar a tela: ' + err.message);
    return;
  }
  voice.screenStream = stream;
  voice.sharingScreen = true;
  syncCallButtons();
  // Mostra a própria tela pra você também
  $('screen-share-label').textContent = `Sua tela — ${me.display_name}`;
  $('screen-video').srcObject = stream;
  $('screen-share-stage').classList.remove('hidden');
  // Envia o vídeo da tela pra todo mundo que já está na call
  const track = stream.getVideoTracks()[0];
  for (const [peerId, pc] of voice.peers) {
    try { voice.screenSenders.set(peerId, pc.addTrack(track, stream)); } catch (e) { console.error('Falha ao enviar tela', e); }
  }
  socket.emit('voice:screen-started');
  // Renegocia com quem já está na call pra incluir o track de vídeo
  for (const [peerId, pc] of voice.peers) {
    pc.createOffer().then((offer) => pc.setLocalDescription(offer))
      .then(() => socket.emit('voice:signal', { to: peerId, signal: { sdp: pc.localDescription } }))
      .catch(() => {});
  }
  // Se parar pelo botão do navegador ("Parar compartilhamento"), encerra aqui também
  track.onended = () => { if (voice.sharingScreen) stopScreenShare(false); };
}

function stopScreenShare(silent) {
  if (voice.screenStream) voice.screenStream.getTracks().forEach((t) => t.stop());
  for (const [peerId, sender] of voice.screenSenders) {
    try { voice.peers.get(peerId)?.removeTrack(sender); } catch { /* peer já saiu */ }
  }
  voice.screenSenders.clear();
  voice.screenStream = null;
  voice.sharingScreen = false;
  syncCallButtons();
  hideScreenStage();
  if (!silent && socket) socket.emit('voice:screen-stopped');
  // Renegocia com os peers pra tirar o track de vídeo da conexão
  for (const [peerId, pc] of voice.peers) {
    pc.createOffer().then((offer) => pc.setLocalDescription(offer))
      .then(() => socket.emit('voice:signal', { to: peerId, signal: { sdp: pc.localDescription } }))
      .catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Grade da chamada: um tile por participante
// Cada tile começa como avatar + nome; quando a pessoa liga a câmera, o MESMO
// tile vira o vídeo dela; quando desliga, volta a ser avatar. A tela
// compartilhada é um tile maior na mesma grade, não uma aba separada.
// ---------------------------------------------------------------------------
const cameraTiles = new Map(); // socketId -> {el, video, avatar, nameEl}
function ensureParticipantTile(socketId, displayName) {
  let tile = cameraTiles.get(socketId);
  if (tile) {
    tile.nameEl.textContent = displayName;
    return tile;
  }
  const grid = $('camera-grid');
  const el = document.createElement('div');
  el.className = 'camera-tile';
  el.dataset.socketId = socketId;
  el.innerHTML = `<div class="camera-avatar" style="${avatarStyle(displayName)}">${initials(displayName)}</div>
    <video class="camera-video hidden" autoplay playsinline></video>
    <div class="camera-name">${esc(displayName)}</div>`;
  // O tile da tela fica primeiro na grade; os participantes vêm depois dele.
  const empty = grid.querySelector('.camera-empty');
  if (empty) grid.insertBefore(el, empty);
  else grid.appendChild(el);
  tile = {
    el,
    video: el.querySelector('video'),
    avatar: el.querySelector('.camera-avatar'),
    nameEl: el.querySelector('.camera-name'),
  };
  cameraTiles.set(socketId, tile);
  updateCameraEmpty();
  return tile;
}
function setTileVideo(socketId, displayName, stream, { muted = false } = {}) {
  const tile = ensureParticipantTile(socketId, displayName);
  const video = tile.video;
  // O muted PRECISA ser definido antes do srcObject, senão o autoplay é
  // bloqueado e o vídeo fica preto (primeiro frame preto, pausado).
  video.muted = muted;
  if (video.srcObject !== stream) video.srcObject = stream;
  video.classList.remove('hidden');
  tile.avatar.classList.add('hidden');
  // Dá play quando os metadados carregarem E agora, e de novo se pausar:
  // play() imediato pode falhar se o vídeo ainda estava escondido.
  const tryPlay = () => { if (!video.paused) return; video.play().catch(() => {}); };
  video.onloadedmetadata = tryPlay;
  video.oncanplay = tryPlay;
  tryPlay();
  // Clicar no tile também reativa o vídeo, se ele tiver pausado.
  tile.el.onclick = () => tryPlay();
}
function clearTileVideo(socketId) {
  const tile = cameraTiles.get(socketId);
  if (!tile) return;
  tile.video.srcObject = null;
  tile.video.classList.add('hidden');
  tile.avatar.classList.remove('hidden');
}
function removeParticipantTile(socketId) {
  const tile = cameraTiles.get(socketId);
  if (!tile) return;
  tile.video.srcObject = null;
  tile.el.remove();
  cameraTiles.delete(socketId);
  updateCameraEmpty();
}
function clearCallGrid() {
  for (const id of [...cameraTiles.keys()]) removeParticipantTile(id);
}
function updateCameraEmpty() {
  const empty = document.querySelector('#camera-grid .camera-empty');
  if (empty) empty.style.display = cameraTiles.size ? 'none' : '';
}
// Sincroniza a grade com quem está na call: cria tile pra quem entrou,
// tira de quem saiu, sem recriar os vídeos que já estão tocando.
function renderCallGrid() {
  if (!voice.channelId) { clearCallGrid(); return; }
  const inCall = participantsList.filter((p) => p.channelId === voice.channelId);
  const ids = new Set(inCall.map((p) => p.socketId));
  if (socket && socket.id) ids.add(socket.id);
  for (const id of [...cameraTiles.keys()]) {
    if (!ids.has(id)) removeParticipantTile(id);
  }
  for (const p of inCall) ensureParticipantTile(p.socketId, p.displayName);
  if (socket && socket.id && me) ensureParticipantTile(socket.id, me.display_name);
  // Se a minha câmera está ligada, garante que a minha prévia continua
  // anexada (não basta o tile existir: o vídeo precisa do stream + play).
  if (voice.cameraOn && voice.cameraStream && socket) {
    setTileVideo(socket.id, me.display_name, voice.cameraStream, { muted: true });
  }
  updateCameraEmpty();
}

// --- Câmeras (WebRTC, de verdade — mesmo mesh da voz e da tela) ---
function toggleCamera() {
  if (voice.cameraOn) stopCamera(false);
  else startCamera();
}
async function startCamera() {
  if (!voice.channelId) { alert('Entra num canal de voz primeiro, depois liga a câmera.'); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  } catch (err) {
    if (err && err.name !== 'NotAllowedError') alert('Não consegui acessar sua câmera: ' + err.message);
    return;
  }
  voice.cameraStream = stream;
  voice.cameraOn = true;
  syncCallButtons();
  setTileVideo(socket.id, me.display_name, stream, { muted: true });
  const track = stream.getVideoTracks()[0];
  for (const [peerId, pc] of voice.peers) {
    try { voice.cameraSenders.set(peerId, pc.addTrack(track, stream)); } catch (e) { console.error('Falha ao enviar câmera', e); }
  }
  socket.emit('voice:camera-started');
  renegotiateAll();
  track.onended = () => { if (voice.cameraOn) stopCamera(false); };
}
function stopCamera(silent) {
  if (voice.cameraStream) voice.cameraStream.getTracks().forEach((t) => t.stop());
  for (const [peerId, sender] of voice.cameraSenders) {
    try { voice.peers.get(peerId)?.removeTrack(sender); } catch { /* peer já saiu */ }
  }
  voice.cameraSenders.clear();
  voice.cameraStream = null;
  voice.cameraOn = false;
  syncCallButtons();
  if (socket) clearTileVideo(socket.id);
  if (!silent && socket) socket.emit('voice:camera-stopped');
  if (!silent) renegotiateAll();
}
function renegotiateAll() {
  for (const [peerId, pc] of voice.peers) {
    pc.createOffer().then((offer) => pc.setLocalDescription(offer))
      .then(() => socket.emit('voice:signal', { to: peerId, signal: { sdp: pc.localDescription } }))
      .catch(() => {});
  }
}

// --- WebRTC mesh ---
function createPeerConnection(peerSocketId) {
  const pc = new RTCPeerConnection(ICE);
  if (voice.stream) voice.stream.getTracks().forEach((t) => pc.addTrack(t, voice.stream));
  // Se eu já estiver compartilhando a tela quando alguém entrar, manda o vídeo pra ele também
  if (voice.screenStream) {
    const track = voice.screenStream.getVideoTracks()[0];
    if (track) voice.screenSenders.set(peerSocketId, pc.addTrack(track, voice.screenStream));
  }
  // Idem pra câmera: quem entrar depois também recebe meu vídeo.
  if (voice.cameraStream) {
    const track = voice.cameraStream.getVideoTracks()[0];
    if (track) voice.cameraSenders.set(peerSocketId, pc.addTrack(track, voice.cameraStream));
  }
  pc.onicecandidate = (e) => {
    if (e.candidate) socket.emit('voice:signal', { to: peerSocketId, signal: { candidate: e.candidate } });
  };
  pc.ontrack = (e) => {
    const track = e.track || (e.streams[0] && e.streams[0].getTracks()[0]);
    if (track && track.kind === 'video') {
      // Tela x câmera: o label do track da tela no Chrome contém
      // 'screen'/'display'/'window'/'tab'; o da câmera, o nome da câmera.
      // Se o label vier vazio, quem está compartilhando tela é o screenSharer.
      const label = (track.label || '').toLowerCase();
      const looksLikeScreen = /screen|display|window|tab|monitor/.test(label);
      const looksLikeCamera = /camera|face|webcam|integrated/.test(label);
      const isScreen = looksLikeScreen || (!looksLikeCamera && peerSocketId === screenSharerId);
      if (isScreen) {
        const video = $('screen-video');
        if (video.srcObject !== (e.streams[0] || null)) video.srcObject = e.streams[0] || new MediaStream([track]);
        $('screen-share-stage').classList.remove('hidden');
        // Sem o play() explícito o vídeo podia ficar preto mesmo com o track chegando
        video.onloadedmetadata = () => video.play().catch(() => {});
        video.play().catch(() => {});
        track.onended = () => hideScreenStage();
      } else {
        // Câmera: o vídeo vai pro tile da pessoa na grade (o avatar vira vídeo).
        const peer = participantsList.find((p) => p.socketId === peerSocketId);
        setTileVideo(peerSocketId, peer?.displayName || 'Participante', e.streams[0] || new MediaStream([track]));
        track.onended = () => clearTileVideo(peerSocketId);
      }
      return;
    }
    let audio = document.querySelector(`#remote-audios audio[data-peer="${peerSocketId}"]`);
    if (!audio) {
      audio = document.createElement('audio');
      audio.dataset.peer = peerSocketId; audio.autoplay = true; audio.playsInline = true;
      $('remote-audios').appendChild(audio);
    }
    audio.srcObject = e.streams[0];
  };
  voice.peers.set(peerSocketId, pc);
  return pc;
}
function removePeer(peerSocketId) {
  const pc = voice.peers.get(peerSocketId);
  if (pc) pc.close();
  voice.peers.delete(peerSocketId);
  voice.screenSenders.delete(peerSocketId);
  voice.cameraSenders.delete(peerSocketId);
  document.querySelector(`#remote-audios audio[data-peer="${peerSocketId}"]`)?.remove();
  if (peerSocketId === screenSharerId) { screenSharerId = null; hideScreenStage(); }
  removeParticipantTile(peerSocketId);
  participantsList = participantsList.filter((p) => p.socketId !== peerSocketId);
  renderChannels(); renderVoicePanel(); renderCallGrid();
}
async function onVoicePeers(peers) {
  // Quem entra inicia a conexão com cada peer que já estava na sala.
  for (const peer of peers) {
    try {
      const pc = createPeerConnection(peer.socketId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('voice:signal', { to: peer.socketId, signal: { sdp: pc.localDescription } });
    } catch (err) { console.error('Falha ao conectar com peer', err); }
  }
}
function onVoiceUserJoined(peer) {
  // Quem já estava só aguarda a oferta de quem entrou.
  participantsList.push({ ...peer, channelId: voice.channelId, speaking: false });
  renderChannels(); renderVoicePanel(); renderCallGrid();
}
async function onVoiceSignal(from, signal) {
  try {
    let pc = voice.peers.get(from);
    if (signal.sdp) {
      if (signal.sdp.type === 'offer') {
        // BUG PRINCIPAL DA TELA PRETA: antes, a cada re-oferta (ex: ao começar
        // a compartilhar a tela) criávamos uma PeerConnection NOVA e abandonávamos
        // a conexão de voz que já estava funcionando. O vídeo chegava na conexão
        // nova, que muitas vezes não completava o ICE, e a tela ficava preta.
        // Agora REUSA a conexão que já existe; só cria uma se não houver nenhuma.
        if (!pc || pc.signalingState === 'closed') pc = createPeerConnection(from);
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit('voice:signal', { to: from, signal: { sdp: pc.localDescription } });
      } else if (signal.sdp.type === 'answer' && pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      }
    } else if (signal.candidate && pc) {
      await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
    }
  } catch (err) { console.error('Erro na sinalização WebRTC', err); }
}

// Detector de "falando" (volume do mic) para acender o anel verde
function startSpeakingDetection() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(voice.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    voice.speakCheck = setInterval(() => {
      analyser.getByteFrequencyData(data);
      const avg = data.reduce((a, b) => a + b, 0) / data.length;
      const speaking = avg > 12 && !voice.muted;
      if (speaking !== voice.speaking) {
        voice.speaking = speaking;
        socket.emit('voice:speaking', { speaking });
        if (socket) cameraTiles.get(socket.id)?.el.classList.toggle('speaking', speaking);
      }
    }, 300);
  } catch { /* sem detecção de fala: a voz continua funcionando */ }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  if (!token) return; // fica na tela de login
  try {
    const data = await api('/api/me');
    me = data.user;
    await enterApp();
  } catch {
    localStorage.removeItem('echos_token'); token = '';
  }
})();
