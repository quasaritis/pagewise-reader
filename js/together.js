// Read together: two readers in the same book. Each sees the other's face and page, can follow
// them as they turn pages, sees their highlights appear, chats and talks over a voice call.
// Everything travels over one private Supabase Realtime channel that only the two of them can join.
import { esc, uid } from './util.js';
import { icon } from './icons.js';
import { toast, sheet } from './ui.js';
import { state } from './store.js';
import { avatar } from './account.js';
import { client } from './cloud.js';
import {
  followList, createRoom, getRoom, endRoom, sendMessage, resolveWork, bookFingerprint,
} from './social.js';

const nameOf = (p) => p?.display_name || p?.username || 'Your friend';
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, { urls: 'stun:global.stun.twilio.com:3478' }];

/* ---------------- start: pick someone you follow ---------------- */
export async function startTogether(reader) {
  if (!state.user) { toast('Sign in to read together.', { action: 'Sign in', onAction: () => { location.hash = '#welcome'; } }); return; }
  if (reader.together) { reader.together.openChat(); return; }
  const s = sheet({ title: 'Read together', body: '<p class="muted">Loading the people you follow…</p>' });
  const people = await followList(state.user.id, 'following').catch(() => []);
  s.body.innerHTML = `<p class="muted tg-intro">Invite someone you follow. You will see each other’s page, follow along as they turn, share highlights, chat and talk.</p>
    ${people.length ? `<ul class="people">${people.map((p) => `<li><button type="button" class="person" data-invite="${esc(p.id)}">${avatar({ name: nameOf(p), avatar: p.avatar_url }, 44)}<span><strong>${esc(nameOf(p))}</strong><span class="small muted">@${esc(p.username)}</span></span></button></li>`).join('')}</ul>`
      : '<div class="empty-mini"><p>You are not following anyone yet. Find readers in the Books tab, follow them, then invite them here.</p><a class="btn ghost sm" href="#books">Find readers</a></div>'}`;
  s.body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-invite]');
    if (!b) return;
    b.disabled = true;
    try {
      const workId = await resolveWork(reader.book).catch(() => '');
      const room = await createRoom(b.dataset.invite, reader.book, workId);
      await sendMessage(b.dataset.invite, `Read “${reader.book.title}” together with me`, room.id);
      s.close();
      await attach(reader, room.id);
      toast('Invite sent. They will appear here when they join.');
    } catch (x) { b.disabled = false; toast(x.message, { tone: 'error' }); }
  });
}

/* ---------------- joining from an invite ---------------- */
let pending = null;
export const takePendingRoom = () => { const r = pending; pending = null; return r; };

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function matchBook(room) {
  const books = state.books;
  return books.find((b) => room.fingerprint && bookFingerprint(b) === room.fingerprint && norm(b.title) === norm(room.title))
    || books.find((b) => room.source_url && b.sourceUrl === room.source_url)
    || books.find((b) => room.work_id && b.workId === room.work_id)
    || books.find((b) => norm(b.title) === norm(room.title));
}

export async function renderTogether(root, nav, roomId) {
  if (!state.user) { root.innerHTML = `<div class="screen"><div class="signin-note big">${icon('people')}<p>Sign in to read together.</p><a class="btn solid" href="#welcome">Sign in</a></div></div>`; return; }
  root.innerHTML = '<div class="screen"><p class="muted">Opening the room…</p></div>';
  const room = await getRoom(roomId).catch(() => null);
  if (!root.isConnected) return;
  if (!room) { root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('people')}<p>This reading room does not exist, or it is not yours.</p><a class="btn ghost sm" href="#inbox">Messages</a></div></div>`; return; }
  if (room.ended_at) { root.innerHTML = `<div class="screen"><div class="empty-mini">${icon('people')}<p>This reading session has ended.</p><a class="btn ghost sm" href="#inbox">Messages</a></div></div>`; return; }
  const partner = room.host === state.user.id ? room.g : room.h;
  const open = (book) => { pending = roomId; nav('read', book.id); };
  const have = matchBook(room);
  if (have) { open(have); return; }
  const free = /gutenberg\.org\/ebooks\/\d+|archive\.org\/details\//.test(room.source_url || '');
  root.innerHTML = `<div class="screen tg-join">
    <div class="screen-head"><div><h1>Read <span class="stroke">together</span></h1><p>${esc(nameOf(partner))} wants to read <strong>${esc(room.title)}</strong>${room.author ? ` by ${esc(room.author)}` : ''} with you.</p></div></div>
    ${free ? `<div class="signin-note big"><p>This book is free. Margin can add the same copy to your library so your pages line up.</p><button class="btn solid" data-free>${icon('cloudDown')}Get the free copy and join</button></div>` : `<div class="signin-note big"><p>Open your own copy of this book to join. The same edition works best: then pages and highlights line up exactly.</p></div>`}
    ${state.books.length ? `<h2 class="sec-h">Or pick it from your library</h2><ul class="tg-pick">${state.books.slice().sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0)).slice(0, 30).map((b) => `<li><button type="button" data-book="${esc(b.id)}"><strong>${esc(b.title)}</strong><span class="small muted">${esc(b.author || '')}</span></button></li>`).join('')}</ul>` : ''}
  </div>`;
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-book]')?.dataset.book;
    if (b) { open(state.books.find((x) => x.id === b)); return; }
    const f = e.target.closest('[data-free]');
    if (f) {
      f.disabled = true;
      const set = (t) => { f.innerHTML = `${icon('cloudDown')}${esc(t)}`; };
      set('Finding the file');
      try {
        const { addFreeCopy } = await import('./discover.js');
        const book = await addFreeCopy(room.source_url, room.title, room.author, set);
        if (root.isConnected) open(book); else toast('The book is in your library. Open the invite again to join.');
      } catch (x) { f.disabled = false; set('Get the free copy and join'); toast(x.message || 'Could not download it.', { tone: 'error' }); }
    }
  });
}

/* ---------------- the live session inside the reader ---------------- */
export async function attach(reader, roomId) {
  const room = await getRoom(roomId).catch(() => null);
  if (!room || room.ended_at) { toast('This reading room has ended.'); return; }
  const t = new Together(reader, room);
  reader.together = t;
  await t.join();
}

class Together {
  constructor(reader, room) {
    this.r = reader;
    this.room = room;
    this.me = state.user;
    this.partner = room.host === state.user.id ? room.g : room.h;
    this.remote = [];           // the partner's highlights, drawn but not saved
    this.follow = true;         // turn pages when they do
    this.partnerHere = false;
    this.partnerLoc = null;
    this.chat = [];
    this.unread = 0;
    this.quietUntil = 0;
    this.fp = bookFingerprint(reader.book);
  }

  async join() {
    this.mount();
    const sb = await client();
    this.sb = sb;
    const ch = sb.channel(`room:${this.room.id}`, { config: { private: true, broadcast: { self: false }, presence: { key: this.me.id } } });
    this.ch = ch;
    ch.on('presence', { event: 'sync' }, () => this.presence());
    ch.on('broadcast', { event: 'loc' }, ({ payload }) => this.onLoc(payload));
    ch.on('broadcast', { event: 'hl' }, ({ payload }) => this.onHighlight(payload));
    ch.on('broadcast', { event: 'unhl' }, ({ payload }) => { this.remote = this.remote.filter((a) => a.rid !== payload.rid); this.r.paintAnns(); });
    ch.on('broadcast', { event: 'chat' }, ({ payload }) => this.onChat(payload));
    ch.on('broadcast', { event: 'call' }, ({ payload }) => this.onCall(payload));
    ch.on('broadcast', { event: 'rtc' }, ({ payload }) => this.onRtc(payload));
    ch.on('broadcast', { event: 'hello' }, () => this.sendLoc(true));
    ch.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await ch.track({ name: this.me.name, avatar: this.me.avatar || '', at: Date.now() });
        this.send('hello', {});
        this.sendLoc(true);
        this.status('');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        this.status('Could not connect to the room. Check your connection.');
      }
    });
  }

  send(event, payload) { this.ch?.send({ type: 'broadcast', event, payload }); }

  /* ---- the bar ---- */
  mount() {
    const bar = document.createElement('div');
    bar.className = 'tg-bar';
    bar.innerHTML = `
      <div class="tg-faces">
        <span class="tg-face me" title="You">${avatar({ name: this.me.name, avatar: this.me.avatar }, 30)}</span>
        <span class="tg-face them away" title="${esc(nameOf(this.partner))}">${avatar({ name: nameOf(this.partner), avatar: this.partner?.avatar_url }, 30)}<i class="tg-dot"></i></span>
        <span class="tg-where small"></span>
      </div>
      <div class="tg-acts">
        <button class="tg-btn" data-tg="goto" title="Go to their page">${icon('people')}<span>Go to them</span></button>
        <button class="tg-btn on" data-tg="follow" aria-pressed="true" title="Turn pages when they do">${icon('sync')}<span>Follow</span></button>
        <button class="tg-btn" data-tg="chat" title="Chat">${icon('review')}<span>Chat</span><b class="tg-badge" hidden></b></button>
        <button class="tg-btn" data-tg="call" title="Voice call">${icon('phone')}<span>Call</span></button>
        <button class="tg-btn quiet" data-tg="leave" title="Leave">${icon('close')}<span>Leave</span></button>
      </div>
      <div class="tg-ring" hidden></div>
      <div class="tg-status small" hidden></div>
      <audio class="tg-audio" autoplay playsinline></audio>`;
    this.r.el.appendChild(bar);
    this.bar = bar;
    const panel = document.createElement('section');
    panel.className = 'tg-chat';
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Chat');
    panel.innerHTML = `<header><strong>Chat with ${esc(nameOf(this.partner))}</strong><button class="icon-btn sm" data-tg="chat-x" aria-label="Close chat">${icon('close')}</button></header>
      <ol class="tg-msgs" aria-live="polite"><li class="muted small">Messages here are only for this session.</li></ol>
      <form class="tg-form"><input name="m" maxlength="1000" placeholder="Say something about this page" autocomplete="off" enterkeyhint="send"><button class="btn solid sm" type="submit">Send</button></form>`;
    this.r.el.appendChild(panel);
    this.panel = panel;
    this.r.el.classList.add('together-on');
    bar.addEventListener('click', (e) => this.click(e));
    panel.addEventListener('click', (e) => this.click(e));
    panel.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = e.target.m;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const msg = { text, at: Date.now(), from: this.me.id };
      this.send('chat', msg);
      this.addChat(msg, true);
    });
  }

  status(text) { const s = this.bar?.querySelector('.tg-status'); if (!s) return; s.textContent = text; s.hidden = !text; }

  click(e) {
    const a = e.target.closest('[data-tg]')?.dataset.tg;
    if (!a) return;
    if (a === 'goto') { if (this.partnerLoc) this.applyLoc(this.partnerLoc, true); else toast(`${nameOf(this.partner)} has not opened the book yet.`); }
    if (a === 'follow') {
      this.follow = !this.follow;
      const b = this.bar.querySelector('[data-tg=follow]');
      b.classList.toggle('on', this.follow); b.setAttribute('aria-pressed', this.follow);
      toast(this.follow ? `Following ${nameOf(this.partner)}’s pages` : 'Reading at your own pace');
      if (this.follow && this.partnerLoc) this.applyLoc(this.partnerLoc, true);
    }
    if (a === 'chat') this.openChat();
    if (a === 'chat-x') { this.panel.hidden = true; }
    if (a === 'call') this.call ? this.hangUp(true) : this.startCall();
    if (a === 'mute') this.toggleMute();
    if (a === 'answer') this.answerCall();
    if (a === 'decline') { this.send('call', { action: 'decline' }); this.ringing(false); }
    if (a === 'leave') this.leave(true);
  }

  openChat() {
    this.panel.hidden = false;
    this.unread = 0;
    this.badge();
    this.panel.querySelector('input').focus();
  }
  badge() { const b = this.bar.querySelector('.tg-badge'); b.hidden = !this.unread; b.textContent = this.unread; }

  presence() {
    const st = this.ch.presenceState();
    const here = !!st[this.partner?.id]?.length;
    if (here !== this.partnerHere) {
      this.partnerHere = here;
      this.bar.querySelector('.tg-face.them').classList.toggle('away', !here);
      if (here) { toast(`${nameOf(this.partner)} joined`); this.sendLoc(true); }
      else { toast(`${nameOf(this.partner)} left the book`); if (this.call) this.hangUp(false); }
      this.where();
    }
  }

  where() {
    const w = this.bar.querySelector('.tg-where');
    if (!this.partnerHere) { w.textContent = `Waiting for ${nameOf(this.partner)}…`; return; }
    const p = this.partnerLoc;
    w.textContent = p ? `${nameOf(this.partner).split(' ')[0]} · ${p.label || `${Math.round((p.p || 0) * 100)}%`}` : `${nameOf(this.partner)} is here`;
  }

  /* ---- pages ---- */
  local(loc, p) {
    // A page turn that came from following them is still reported, marked as an echo,
    // so their bar shows where we are without them jumping back.
    const echo = Date.now() < this.quietUntil;
    this.lastLoc = { loc, p };
    clearTimeout(this.locT);
    this.locT = setTimeout(() => this.sendLoc(false, echo), 250);
  }
  sendLoc(force, echo = false) {
    const e = this.r.engine;
    if (!e || !this.ch) return;
    const loc = this.lastLoc?.loc || e.location;
    if (!loc) return;
    const pl = e.pageLabel || {};
    const label = this.r.doc?.kind === 'paged' ? `page ${pl.short ?? ''}` : `${Math.round((e.progress || 0) * 100)}%`;
    this.send('loc', { loc, p: e.progress || 0, kind: this.r.doc?.kind, fp: this.fp, label, force: !!force, echo });
  }
  onLoc(m) {
    this.partnerLoc = m;
    if (!this.partnerHere) { this.partnerHere = true; this.bar.querySelector('.tg-face.them').classList.remove('away'); }
    this.where();
    if (this.follow && !m.force && !m.echo) this.applyLoc(m);
    if (m.fp !== this.fp && !this.warned) { this.warned = true; toast('Your copies are different files, so pages may not line up exactly.', { duration: 6000 }); }
  }
  applyLoc(m, user = false) {
    if (m.kind !== this.r.doc?.kind) { if (user) toast('Your copies are in different formats, so you cannot jump to their page.'); return; }
    this.quietUntil = Date.now() + 700;
    this.r.engine.goTo(m.loc);
  }

  /* ---- highlights ---- */
  highlight(ann) {
    const { id, bookId, updatedAt, createdAt, note, ...rest } = ann;
    this.send('hl', { ann: rest, rid: id, name: this.me.name });
  }
  unhighlight(ann) { this.send('unhl', { rid: ann.id }); }
  onHighlight(m) {
    if (m.ann && (m.ann.kind || m.ann.type === 'highlight')) {
      this.remote.push({ ...m.ann, id: `tg-${uid()}`, rid: m.rid, remote: true, bookId: this.r.id });
      this.r.paintAnns();
    }
    const text = (m.ann?.text || '').slice(0, 90);
    this.addChat({ text: `highlighted “${text}${(m.ann?.text || '').length > 90 ? '…' : ''}”`, at: Date.now(), from: this.partner.id, system: true });
    toast(`${nameOf(this.partner)} highlighted a passage`, { action: 'Show me', onAction: () => this.r.jumpTo(m.ann) });
  }

  /* ---- chat ---- */
  onChat(m) {
    this.addChat(m, false);
    if (this.panel.hidden) { this.unread++; this.badge(); toast(`${nameOf(this.partner)}: ${m.text.slice(0, 80)}`, { action: 'Reply', onAction: () => this.openChat() }); }
  }
  addChat(m, mine) {
    const list = this.panel.querySelector('.tg-msgs');
    const who = mine ? 'You' : nameOf(this.partner);
    list.insertAdjacentHTML('beforeend', `<li class="tg-m${mine ? ' me' : ''}${m.system ? ' sys' : ''}"><b>${esc(who)}</b> ${esc(m.text)}</li>`);
    list.lastElementChild.scrollIntoView({ block: 'end' });
  }

  /* ---- voice: WebRTC, signalled over the room channel ---- */
  ringing(on, text = '') {
    const r = this.bar.querySelector('.tg-ring');
    r.hidden = !on;
    r.innerHTML = on ? `<span>${esc(text)}</span><button class="btn solid sm" data-tg="answer">${icon('phone')}Join call</button><button class="btn ghost sm" data-tg="decline">Not now</button>` : '';
  }
  async mic() {
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch { toast('Margin needs your microphone for the call. Allow it in your browser’s site settings.', { tone: 'error', duration: 7000 }); return null; }
  }
  newPeer() {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    pc.onicecandidate = (e) => { if (e.candidate) this.send('rtc', { candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => { const a = this.bar.querySelector('.tg-audio'); a.srcObject = e.streams[0]; a.play().catch(() => {}); };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') { clearTimeout(this.callT); this.callUI('live'); }
      if (s === 'failed') { toast('The call could not connect on this network.', { tone: 'error' }); this.hangUp(true); }
    };
    this.stream.getTracks().forEach((tr) => pc.addTrack(tr, this.stream));
    this.pc = pc;
    this.callT = setTimeout(() => { if (pc.connectionState !== 'connected') { toast('The call could not connect. Try again, or try another network.', { tone: 'error' }); this.hangUp(true); } }, 25000);
    return pc;
  }
  async startCall() {
    if (!this.partnerHere) { toast(`${nameOf(this.partner)} is not in the book right now.`); return; }
    this.stream = await this.mic();
    if (!this.stream) return;
    this.call = 'calling';
    this.callUI('calling');
    this.send('call', { action: 'ring', name: this.me.name });
  }
  async answerCall() {
    this.ringing(false);
    this.stream = await this.mic();
    if (!this.stream) { this.send('call', { action: 'decline' }); return; }
    this.call = 'joining';
    this.newPeer();
    this.callUI('joining');
    this.send('call', { action: 'accept' });
  }
  async onCall(m) {
    if (m.action === 'ring') { if (this.call) { this.send('call', { action: 'busy' }); return; } this.ringing(true, `${nameOf(this.partner)} is calling`); }
    if (m.action === 'accept' && this.call === 'calling') {
      const pc = this.newPeer();
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.send('rtc', { sdp: pc.localDescription.toJSON() });
    }
    if (m.action === 'decline') { if (this.call) { toast(`${nameOf(this.partner)} cannot talk right now.`); this.hangUp(false); } this.ringing(false); }
    if (m.action === 'end') { this.ringing(false); if (this.call) { toast('Call ended'); this.hangUp(false); } }
  }
  async onRtc(m) {
    const pc = this.pc;
    if (!pc) return;
    try {
      if (m.sdp) {
        await pc.setRemoteDescription(m.sdp);
        if (m.sdp.type === 'offer') {
          const ans = await pc.createAnswer();
          await pc.setLocalDescription(ans);
          this.send('rtc', { sdp: pc.localDescription.toJSON() });
        }
        for (const c of this.iceQueue || []) await pc.addIceCandidate(c).catch(() => {});
        this.iceQueue = [];
      } else if (m.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(m.candidate).catch(() => {});
        else (this.iceQueue ||= []).push(m.candidate);
      }
    } catch (e) { console.warn('call signalling', e); }
  }
  callUI(mode) {
    const b = this.bar.querySelector('[data-tg=call]');
    b.classList.toggle('live', mode === 'live');
    b.classList.toggle('on', !!mode);
    b.querySelector('span').textContent = mode === 'live' ? 'End call' : mode ? 'Connecting…' : 'Call';
    let mute = this.bar.querySelector('[data-tg=mute]');
    if (mode === 'live' && !mute) {
      b.insertAdjacentHTML('beforebegin', `<button class="tg-btn" data-tg="mute" aria-pressed="false">${icon('mic')}<span>Mute</span></button>`);
    } else if (!mode && mute) mute.remove();
  }
  toggleMute() {
    const tr = this.stream?.getAudioTracks()[0];
    if (!tr) return;
    tr.enabled = !tr.enabled;
    const b = this.bar.querySelector('[data-tg=mute]');
    b.setAttribute('aria-pressed', !tr.enabled); b.classList.toggle('on', !tr.enabled);
    b.querySelector('span').textContent = tr.enabled ? 'Mute' : 'Unmute';
    b.querySelector('svg')?.outerHTML && (b.querySelector('svg').outerHTML = icon(tr.enabled ? 'mic' : 'micOff'));
  }
  hangUp(tell) {
    if (tell) this.send('call', { action: 'end' });
    clearTimeout(this.callT);
    this.pc?.close(); this.pc = null;
    this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null;
    this.iceQueue = [];
    this.call = null;
    const a = this.bar?.querySelector('.tg-audio'); if (a) a.srcObject = null;
    this.callUI(null);
  }

  /* ---- leaving ---- */
  async leave(byUser = false) {
    if (this.left) return;
    this.left = true;
    if (this.call) this.hangUp(true);
    clearTimeout(this.locT);
    try { await this.ch?.untrack(); } catch {}
    if (this.ch) this.sb.removeChannel(this.ch);
    this.bar?.remove(); this.panel?.remove();
    this.r.el?.classList.remove('together-on');
    this.r.together = null;
    this.remote = [];
    this.r.paintAnns?.();
    if (byUser) {
      if (this.room.host === this.me.id) endRoom(this.room.id).catch(() => {});
      toast('You left the reading room. Your place in the book is kept.');
    }
  }
}
