// Messages: private conversations between two readers, live while the app is open.
import { esc, fmtAgo } from './util.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import { state, on } from './store.js';
import { avatar } from './account.js';
import { conversations, thread, sendMessage, markRead, profileByUsername, getRoom } from './social.js';

const nameOf = (p) => p?.display_name || p?.username || 'A reader';
const signIn = `<div class="screen"><div class="signin-note big">${icon('review')}<p>Sign in to message other readers.</p><a class="btn solid" href="#welcome">Sign in</a></div></div>`;

export async function renderInbox(root) {
  if (!state.user) { root.innerHTML = signIn; return; }
  root.innerHTML = `<div class="screen inbox"><div class="screen-head"><div><h1>Messages</h1><p>Talk about books with the readers you follow, and invite them to read together.</p></div></div><div class="ib-list"><p class="muted">Loading…</p></div></div>`;
  const box = root.querySelector('.ib-list');
  const draw = async () => {
    const list = await conversations().catch(() => null);
    if (!box.isConnected) return;
    if (!list) { box.innerHTML = `<div class="empty-mini">${icon('wifiOff')}<p>Messages could not load. Check your connection.</p></div>`; return; }
    box.innerHTML = list.length ? `<ul class="convos">${list.map((c) => `<li><a class="convo${c.unread ? ' unread' : ''}" href="#chat/${esc(c.other.username)}">
      ${avatar({ name: nameOf(c.other), avatar: c.other.avatar_url }, 48)}
      <span class="cv-t"><strong>${esc(nameOf(c.other))}</strong><span class="cv-last">${c.last.sender === state.user.id ? 'You: ' : ''}${c.last.room_id ? 'Invited to read together' : esc(c.last.body.slice(0, 90))}</span></span>
      <span class="cv-m"><span class="small muted">${esc(fmtAgo(new Date(c.last.created_at).getTime()))}</span>${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</span>
    </a></li>`).join('')}</ul>` : `<div class="empty-mini">${icon('people')}<p>No messages yet. Open a reader’s profile and tap Message.</p><a class="btn ghost sm" href="#books">Find readers</a></div>`;
  };
  await draw();
  const off = on('dm', () => { if (box.isConnected) draw(); else off(); });
}

export async function renderChat(root, nav, username) {
  if (!state.user) { root.innerHTML = signIn; return; }
  root.innerHTML = '<div class="screen chat"><p class="muted">Loading…</p></div>';
  const other = await profileByUsername(username).catch(() => null);
  if (!root.isConnected) return;
  if (!other) { root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('user')}<p>There is no reader called @${esc(username)}.</p><a class="btn ghost sm" href="#inbox">Back to messages</a></div></div>`; return; }
  if (other.id === state.user.id) { nav('inbox'); return; }
  document.title = `${nameOf(other)} · Messages · Margin`;
  root.innerHTML = `<div class="screen chat">
    <header class="ch-head"><a class="icon-btn" href="#inbox" aria-label="Back to messages">${icon('back')}</a><a class="who" href="#u/${esc(other.username)}">${avatar({ name: nameOf(other), avatar: other.avatar_url }, 36)}<span>${esc(nameOf(other))}<span class="small muted"> @${esc(other.username)}</span></span></a></header>
    <ol class="ch-list" aria-live="polite"><li class="muted small">Loading…</li></ol>
    <form class="ch-form"><label class="sr-only" for="ch-in">Message</label><textarea id="ch-in" name="body" rows="1" maxlength="4000" placeholder="Write a message" enterkeyhint="send"></textarea><button class="btn solid" type="submit" aria-label="Send">${icon('send')}</button></form>
  </div>`;
  const list = root.querySelector('.ch-list');
  const form = root.querySelector('.ch-form');
  const ta = form.body;
  let msgs = [];
  const rooms = new Map();
  const bubble = (m) => {
    const mine = m.sender === state.user.id;
    const room = m.room_id ? rooms.get(m.room_id) : null;
    const body = m.room_id
      ? `<div class="ch-room">${icon('people')}<div><strong>${mine ? 'You invited them' : `${esc(nameOf(other))} invited you`} to read together</strong><p>${esc(room?.title || m.body)}</p>${room && !room.ended_at ? `<a class="btn ${mine ? 'ghost' : 'solid'} sm" href="#together/${esc(m.room_id)}">${mine ? 'Back to the room' : 'Join'}</a>` : '<span class="small muted">This room has ended.</span>'}</div></div>`
      : `<p>${esc(m.body).replace(/\n/g, '<br>')}</p>`;
    return `<li class="msg${mine ? ' me' : ''}">${body}<time class="small">${esc(fmtAgo(new Date(m.created_at).getTime()))}</time></li>`;
  };
  const draw = (stick = true) => {
    list.innerHTML = msgs.length ? msgs.map(bubble).join('') : `<li class="ch-empty muted">Say hello to ${esc(nameOf(other))}.</li>`;
    if (stick) list.lastElementChild?.scrollIntoView({ block: 'end' });
  };
  const loadRooms = async () => {
    const ids = [...new Set(msgs.filter((m) => m.room_id && !rooms.has(m.room_id)).map((m) => m.room_id))];
    for (const id of ids) rooms.set(id, await getRoom(id).catch(() => null));
  };

  const off = on('dm', async (e) => {
    if (!list.isConnected) { off(); return; }
    const m = e.detail;
    if (m.sender !== other.id) return;
    msgs.push(m);
    await loadRooms();
    draw();
    markRead(other.id).catch(() => {});
  });
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(160, ta.scrollHeight)}px`; };
  ta.addEventListener('input', grow);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (!body) return;
    ta.value = ''; grow();
    const temp = { id: 'tmp', sender: state.user.id, recipient: other.id, body, created_at: new Date().toISOString() };
    msgs.push(temp); draw();
    try { msgs[msgs.indexOf(temp)] = await sendMessage(other.id, body); }
    catch (x) { msgs = msgs.filter((m) => m !== temp); draw(); ta.value = body; toast(x.message, { tone: 'error' }); }
  });
  if (matchMedia('(pointer: fine)').matches) ta.focus();
  // Load history after the form is live, so a quick send is never lost.
  const past = await thread(other.id).catch(() => []);
  msgs = [...past, ...msgs.filter((m) => !past.some((x) => x.id === m.id))];
  await loadRooms();
  draw();
  markRead(other.id).catch(() => {});
}
