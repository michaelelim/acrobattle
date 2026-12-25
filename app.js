import qrcode from './vendor/qrcode.mjs'
import { CATEGORIES } from './categories.js?v=2'
import { WORD_IDEAS } from './words.js'
import {
  MAX_PLAYERS, SUBMIT_MS, VOTE_MS, FINAL_SUBMIT_MS, CATEGORY_PICK_MS, CATEGORY_REVEAL_MS, TARGET_SCORE,
  MIN_ENTRIES, CATEGORY_OFFERS, WINNER_FIRST_BONUS, WINNER_SECOND_BONUS, letterCountForRound, randomLetters,
  submitMsForLetters, shuffle, validateEntry, isValidBallot, scoreRound
} from './rules.js?v=8'
import { genCode, genId, openRoom, roomUrl, parseJoinPayload, clampBroker } from './net.js'
import { initAudio, unlockAudio, playCue, startMusic, stopMusic, configureMusicForRole, duckMusic, tickCountdown } from './audio.js?v=5'

const app = document.getElementById('app')
const toastEl = document.getElementById('toast')

const SNAP_MS = 200
const HEARTBEAT_MS = 900
const DISCONNECT_MS = 15000
const STALE_MS = 60000
const RANDOM_OFFER_CHANCE = 0.25
const MIN_REACTION_GAP = 550
const REACTIONS = [
  { emoji: '❤️', label: 'love' },
  { emoji: '👏', label: 'clap' },
  { emoji: '😂', label: 'funny face' },
  { emoji: '🤣', label: 'rolling laugh' },
  { emoji: '🤪', label: 'zany face' },
  { emoji: '😜', label: 'silly face' },
  { emoji: '😎', label: 'cool' },
  { emoji: '🥳', label: 'party face' },
  { emoji: '🤩', label: 'star-struck' },
  { emoji: '😱', label: 'shocked' },
  { emoji: '🤯', label: 'mind blown' },
  { emoji: '💩', label: 'poop' },
  { emoji: '🤡', label: 'clown' },
  { emoji: '👻', label: 'ghost' },
  { emoji: '🤖', label: 'robot' },
  { emoji: '🐸', label: 'frog' },
  { emoji: '🙈', label: 'see-no-evil' },
  { emoji: '🙊', label: 'speak-no-evil' },
  { emoji: '🔥', label: 'fire' },
  { emoji: '🎉', label: 'party' }
]

let session = null
let hostTimer = null
let toastTimer = null
let lastRenderKey = ''
let lastPhaseKey = ''
let audioPhaseKey = ''
let lastRoundCueKey = ''
let lastFinalChallenge = null

const ui = {
  draft: '',
  voteFirst: null,
  voteSecond: null,
  helpOpen: false,
  helpWords: [],
  helpUsed: false,
  helpFree: false,
  editingSubmission: false,
  finalPicks: {}
}

const scan = { active: false, stream: null, raf: 0, last: 0, onKey: null }

/* ------------------------------------------------------------------ */
/* small utilities                                                     */
/* ------------------------------------------------------------------ */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function toast(message) {
  toastEl.textContent = message
  toastEl.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastEl.hidden = true }, 2600)
}

function saveName(name) {
  try { localStorage.setItem('acrophone-name', name) } catch (e) {}
}

function loadName() {
  try { return localStorage.getItem('acrophone-name') || '' } catch (e) { return '' }
}

function playerKey(code) { return 'acrophone-player-' + String(code).toUpperCase() }

function loadPlayerRecord(code) {
  try {
    const rec = JSON.parse(localStorage.getItem(playerKey(code)) || 'null')
    return rec && typeof rec.id === 'string' && rec.id ? rec : null
  } catch (e) { return null }
}

function savePlayerRecord(code, name, id) {
  try {
    localStorage.setItem(playerKey(code), JSON.stringify({ name, id, at: Date.now() }))
  } catch (e) {}
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/)
  return ((parts[0] || '?').charAt(0) + (parts[1] ? parts[1].charAt(0) : '')).toUpperCase()
}

function renderEntryText(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).map(word => {
    const first = word.charAt(0)
    const rest = word.slice(1)
    return `<span class="word"><b>${esc(first)}</b>${esc(rest)}</span>`
  }).join(' ')
}

function myId() {
  return session ? session.selfId : null
}

function role() {
  return session ? session.role : null
}

function currentSnap() {
  if (!session || !session.snap) return null
  const snap = session.snap
  const you = currentYou()
  if (snap.final?.active && snap.phase === 'submit' && you?.finalChallenge) {
    const challenge = (snap.final.challenges || []).find(c => c.index === you.finalChallenge)
    if (challenge && (snap.category !== challenge.category || (snap.letters || []).join('') !== challenge.letters.join(''))) {
      return { ...snap, category: challenge.category, letters: challenge.letters.slice(), letterCount: challenge.letters.length }
    }
  }
  return snap
}

function currentYou() {
  if (!session) return null
  return session.role === 'host' ? session.snap?.you : session.you
}

function phaseTotal(snap) {
  const phase = snap?.phase
  if (phase === 'submit') return snap.final?.active ? FINAL_SUBMIT_MS : submitMsForLetters((snap.letters || []).length || 3)
  if (phase === 'vote') return VOTE_MS
  if (phase === 'category_pick') return CATEGORY_PICK_MS
  if (phase === 'category_reveal') return CATEGORY_REVEAL_MS
  return 0
}

function remainingFromState(state) {
  const now = Date.now()
  if (state.phase === 'submit') return Math.max(0, state.phaseDeadline - now)
  if (state.phase === 'vote') return Math.max(0, state.phaseDeadline - now)
  if (state.phase === 'category_pick') return Math.max(0, state.categoryDeadline - now)
  if (state.phase === 'category_reveal') return Math.max(0, state.phaseDeadline - now)
  return 0
}

function remainingForView() {
  const snap = currentSnap()
  if (!snap) return 0
  if (session.role === 'host' && session.state) return remainingFromState(session.state)
  const base = Math.max(0, Number(snap.phaseRemaining) || 0)
  const elapsed = Math.max(0, performance.now() - (session.snapAt || performance.now()))
  return Math.max(0, base - elapsed)
}

function formatSubmitTime(ms) {
  return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1) + 's'
}

function submitElapsedMs(state, now = Date.now()) {
  const total = state.final?.active ? FINAL_SUBMIT_MS : submitMsForLetters(state.letters.length)
  const start = (state.phaseDeadline || now) - total
  return Math.max(0, Math.min(total, now - start))
}

function resetRoundUi() {
  ui.draft = ''
  ui.voteFirst = null
  ui.voteSecond = null
  ui.helpOpen = false
  ui.helpWords = []
  ui.helpUsed = false
  ui.helpFree = false
  ui.editingSubmission = false
  ui.finalPicks = {}
}

/* ------------------------------------------------------------------ */
/* home                                                                */
/* ------------------------------------------------------------------ */

function renderHome() {
  configureMusicForRole(true)
  stopMusic()
  audioPhaseKey = ''
  lastRoundCueKey = ''
  lastFinalChallenge = null
  lastRenderKey = 'home'
  lastPhaseKey = ''
  if (hostTimer) { clearInterval(hostTimer); hostTimer = null }
  closeScanner()
  removeQrOverlay()
  const params = new URLSearchParams(location.search)
  const prefill = (params.get('room') || '').toUpperCase()
  app.innerHTML = `
    <div class="screen home">
      <div class="home-grid">
        <section class="home-hero">
          <div class="logo-tiles" aria-hidden="true"><span>B</span><span>R</span><span>U</span></div>
          <div class="eyebrow">Phone party game · 3 to 10 players</div>
          <h1>Acrobattle</h1>
          <p class="lede">Three letters. One phrase. Sixty seconds. A backronym battle for quick wits.</p>
          <div class="steps">
            <div><b>1</b><span>Pick a category</span></div>
            <div><b>2</b><span>Build a backronym in time</span></div>
            <div><b>3</b><span>Vote for 1st and 2nd place</span></div>
            <div><b>4</b><span>Reach the final showdown</span></div>
          </div>
        </section>
        <section class="panel home-panel">
          <div class="field">
            <label for="name">Your name</label>
            <input id="name" type="text" maxlength="24" autocomplete="nickname" placeholder="e.g. Alex" value="${esc(loadName())}">
          </div>
          <div class="divider">Join a room</div>
          <div class="field">
            <label for="code">Room code</label>
            <input id="code" class="code" type="text" maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="ABC123" value="${esc(prefill)}">
          </div>
          <button class="btn primary big" data-action="join-room">Join room</button>
          <button class="btn scan-btn" data-action="scan-qr">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/>
              <path d="M8 12h8"/>
            </svg>
            Scan QR code
          </button>
          <p class="hint scan-hint">No app needed. Point your camera at the host's screen.</p>
          <div class="host-cta">
            <div class="divider">Starting the game?</div>
            <button class="btn host-btn big" data-action="create-room">Host a room</button>
            <p class="hint">The host keeps the game open. Closing or reloading their tab ends the session.</p>
          </div>
        </section>
      </div>
    </div>`
}

function focusHomeInput() {
  const params = new URLSearchParams(location.search)
  const prefill = (params.get('room') || '').toUpperCase()
  requestAnimationFrame(() => {
    const target = prefill ? document.getElementById('code') : document.getElementById('name')
    if (target) target.focus({ preventScroll: true })
  })
}

/* ------------------------------------------------------------------ */
/* QR scanner (camera)                                                 */
/* ------------------------------------------------------------------ */

async function openScanner() {
  if (scan.active) return
  if (!window.jsQR) { toast('QR scanning is not available here. Type the room code instead.'); return }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('This browser cannot open the camera. Type the room code instead.'); return
  }
  scan.active = true
  const el = document.createElement('div')
  el.id = 'scanner'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', 'Scan a room QR code')
  el.innerHTML = `
    <video id="scan-video" playsinline muted autoplay></video>
    <div class="scan-overlay">
      <div class="scan-copy"><strong>Scan the host's QR code</strong><span>Line the code up inside the frame</span></div>
      <div class="scan-frame" aria-hidden="true"></div>
      <button class="btn scan-cancel" data-scan-cancel>Cancel</button>
    </div>
    <canvas id="scan-canvas" hidden></canvas>`
  el.addEventListener('click', e => {
    if (e.target.closest('[data-scan-cancel]')) closeScanner()
  })
  document.body.appendChild(el)
  document.body.classList.add('scan-open')
  const onKey = e => { if (e.key === 'Escape') closeScanner() }
  document.addEventListener('keydown', onKey)
  scan.onKey = onKey
  try {
    scan.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    })
    if (!scan.active) { scan.stream.getTracks().forEach(t => t.stop()); return }
    const video = document.getElementById('scan-video')
    video.srcObject = scan.stream
    await video.play()
    scan.raf = requestAnimationFrame(scanTick)
  } catch (err) {
    closeScanner()
    toast('Camera not available. Type the room code instead.')
  }
}

function scanTick() {
  if (!scan.active) return
  const now = Date.now()
  if (now - scan.last < 120) { scan.raf = requestAnimationFrame(scanTick); return }
  scan.last = now
  const video = document.getElementById('scan-video')
  const canvas = document.getElementById('scan-canvas')
  if (video && canvas && video.readyState >= 2 && video.videoWidth) {
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const found = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
      if (found) {
        const payload = parseJoinPayload(found.data)
        if (payload.code) {
          closeScanner()
          const input = document.getElementById('code')
          if (input) input.value = payload.code
          toast('Joining room ' + payload.code)
          joinRoomAsPlayer({ code: payload.code, broker: payload.broker, fixedBroker: payload.broker != null })
          return
        }
      }
    }
  }
  scan.raf = requestAnimationFrame(scanTick)
}

function closeScanner() {
  if (!scan.active && !document.getElementById('scanner')) return
  scan.active = false
  if (scan.raf) { cancelAnimationFrame(scan.raf); scan.raf = 0 }
  if (scan.stream) {
    try { scan.stream.getTracks().forEach(t => t.stop()) } catch (e) {}
    scan.stream = null
  }
  const el = document.getElementById('scanner')
  if (el) el.remove()
  document.body.classList.remove('scan-open')
  if (scan.onKey) { document.removeEventListener('keydown', scan.onKey); scan.onKey = null }
}

/* ------------------------------------------------------------------ */
/* QR display                                                          */
/* ------------------------------------------------------------------ */

function makeQrSvg(url, cellSize = 4) {
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  return qr.createSvgTag({ cellSize, margin: 2, scalable: true })
}

function drawInlineQr() {
  const box = document.getElementById('qr')
  if (!box || !session || session.role !== 'host') return
  if (!session.connected) {
    if (box.dataset.state !== 'waiting') {
      box.dataset.state = 'waiting'
      box.innerHTML = '<div class="qr-wait">Connecting...</div>'
    }
    return
  }
  const url = roomUrl(session.code, session.brokerIndex)
  if (box.dataset.url === url) return
  try {
    box.innerHTML = makeQrSvg(url, 4)
    box.dataset.url = url
    box.dataset.state = 'ready'
  } catch (e) {
    box.textContent = 'QR unavailable'
  }
}

function showQrFull() {
  if (!session?.code) return
  if (session.role === 'host' && !session.connected) { toast('Still connecting to the relay.'); return }
  const existing = document.getElementById('qr-full')
  if (existing) { existing.remove(); return }
  let svg = ''
  try {
    const url = roomUrl(session.code, session.role === 'host' ? session.brokerIndex : session.broker)
    svg = makeQrSvg(url, 12)
  } catch (e) {}
  const el = document.createElement('div')
  el.id = 'qr-full'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', 'Room QR code')
  el.innerHTML = `
    <div class="qr-big">${svg}</div>
    <div class="qr-join-code">${esc(session.code)}</div>
    <div class="qr-close">Tap anywhere to close</div>`
  el.addEventListener('click', () => el.remove())
  document.body.appendChild(el)
  const onKey = e => {
    if (e.key === 'Escape') { el.remove(); document.removeEventListener('keydown', onKey) }
  }
  document.addEventListener('keydown', onKey)
}

function removeQrOverlay() {
  const el = document.getElementById('qr-full')
  if (el) el.remove()
}

/* ------------------------------------------------------------------ */
/* host state                                                          */
/* ------------------------------------------------------------------ */

function createInitialState(code, hostId, hostName) {
  return {
    code,
    phase: 'lobby',
    round: 0,
    version: 1,
    players: {
      [hostId]: { name: hostName, connected: true, isHost: true, lastSeen: Date.now() }
    },
    knownNames: { [hostId]: hostName },
    scores: { [hostId]: 0 },
    usedCategories: [],
    lastCategory: null,
    categoryOffers: [],
    chooserId: null,
    categoryDeadline: 0,
    category: null,
    letters: [],
    phaseDeadline: 0,
    submissions: [],
    publicEntries: null,
    entrySeq: 0,
    submitSeq: 0,
    votes: {},
    helpUsed: {},
    roundResult: null,
    previousWinnerId: null,
    lastRoundPlayerPoints: {},
    suddenDeath: null,
    final: null,
    winnerId: null,
    history: []
  }
}

function standingsFor(state) {
  const ids = new Set(Object.keys(state.players))
  for (const [id, score] of Object.entries(state.scores)) {
    if (score > 0) ids.add(id)
  }
  return Array.from(ids).map(id => ({
    id,
    name: state.players[id]?.name || state.knownNames[id] || 'Player',
    score: state.scores[id] || 0,
    connected: !!state.players[id]?.connected,
    isHost: !!state.players[id]?.isHost
  })).sort((a, b) =>
    b.score - a.score ||
    Number(b.isHost) - Number(a.isHost) ||
    a.name.localeCompare(b.name)
  )
}

function publicRoundResult(rr, state = null) {
  if (!rr) return null
  const cancelledCount = rr.cancelledCount || 0
  if (rr.skipped) {
    return { skipped: true, reason: rr.reason, entries: [], winnerBonus: 0, ballots: 0, cancelledCount, winnerVoterCount: 0, winnerFirstVoterCount: 0, winnerSecondVoterCount: 0 }
  }
  const winnerName = rr.winnerPlayerId
    ? (state?.players?.[rr.winnerPlayerId]?.name || state?.knownNames?.[rr.winnerPlayerId] || 'Player')
    : null
  return {
    skipped: false,
    winnerBonus: rr.winnerBonus,
    ballots: rr.ballots,
    cancelledCount,
    winnerVoterCount: rr.winnerVoterCount || 0,
    winnerFirstVoterCount: rr.winnerFirstVoterCount || 0,
    winnerSecondVoterCount: rr.winnerSecondVoterCount || 0,
    winnerEntryId: rr.winnerEntryId,
    winnerName,
    entries: (rr.entries || []).map(e => ({
      id: e.id,
      text: e.text,
      first: e.first,
      second: e.second,
      votePoints: e.votePoints,
      speedBonus: e.speedBonus,
      winnerBonus: e.winnerBonus,
      total: e.total,
      winner: e.winner
    }))
  }
}

function finalistName(final, id) {
  return final?.finalists?.find(p => p.id === id)?.name || 'Player'
}

function lowestScoreIds(state) {
  const connected = Object.keys(state.players).filter(id => state.players[id]?.connected)
  const ids = connected.length ? connected : Object.keys(state.players)
  if (!ids.length) return []
  const lowest = Math.min(...ids.map(id => state.scores[id] || 0))
  return ids.filter(id => (state.scores[id] || 0) === lowest)
}

function canGetFreeHint(state, playerId) {
  return lowestScoreIds(state).includes(playerId)
}

function publicFinalLeg(leg) {
  if (!leg) return null
  return {
    leg: leg.leg,
    category: leg.category,
    letters: leg.letters.slice(),
    ballots: leg.ballots,
    cancelledCount: leg.cancelledCount || 0,
    entries: leg.entries.map(e => ({
      id: e.id,
      playerId: e.playerId,
      text: e.text,
      votes: e.votes,
      winner: e.winner
    })),
    legWinnerId: leg.legWinnerId,
    voteTotals: { ...leg.voteTotals },
    legWins: { ...leg.legWins }
  }
}

function currentFinalChallengeFor(state, playerId) {
  const f = state.final
  if (!f?.active || !f.finalistIds.includes(playerId)) return null
  for (const challenge of f.challenges || []) {
    const entry = state.submissions.find(s => s.playerId === playerId && s.challenge === challenge.index)
    if (!entry || !entry.locked) return challenge.index
  }
  return null
}

function snapshotFor(viewerId) {
  const state = session.state
  const connectedPlayers = Object.values(state.players).filter(p => p.connected)
  const connectedIds = Object.entries(state.players).filter(([, p]) => p.connected).map(([id]) => id)
  const players = Object.entries(state.players).map(([id, p]) => ({
    id, name: p.name, connected: p.connected, isHost: p.isHost
  })).sort((a, b) =>
    Number(b.isHost) - Number(a.isHost) ||
    Number(b.connected) - Number(a.connected) ||
    a.name.localeCompare(b.name)
  )

  const finalActive = !!state.final?.active
  const finalistIds = finalActive ? state.final.finalistIds : []
  const submitterIds = finalActive ? finalistIds : connectedIds
  const voterIds = finalActive ? connectedIds.filter(id => !finalistIds.includes(id)) : connectedIds
  const viewerFinalChallenge = finalActive && state.phase === 'submit' && !state.final.intro && viewerId
    ? currentFinalChallengeFor(state, viewerId)
    : null
  const viewerChallenge = viewerFinalChallenge
    ? state.final.challenges.find(c => c.index === viewerFinalChallenge)
    : null
  const mainChallenge = viewerChallenge || (finalActive ? state.final.challenges[0] : null)
  const finalEntries = finalActive ? state.submissions.filter(s => s.challenge) : []
  const finalEntriesLocked = finalEntries.filter(s => s.locked).length

  let you = null
  if (viewerId) {
    const isFinalist = finalActive && finalistIds.includes(viewerId)
    const own = finalActive
      ? (isFinalist && viewerFinalChallenge != null
          ? state.submissions.find(s => s.playerId === viewerId && s.challenge === viewerFinalChallenge) || null
          : null)
      : state.submissions.find(s => s.playerId === viewerId) || null
    const ballot = state.votes[viewerId] || null
    const finalSubmissions = isFinalist && state.phase === 'submit'
      ? state.submissions.filter(s => s.playerId === viewerId).sort((a, b) => (a.challenge || 0) - (b.challenge || 0))
          .map(s => ({ challenge: s.challenge, text: s.text, elapsedMs: s.elapsedMs || 0, locked: !!s.locked }))
      : null
    you = {
      ownEntryId: own ? own.id : null,
      submission: state.phase === 'submit' && own
        ? { id: own.id, challenge: own.challenge || null, text: own.text, elapsedMs: own.elapsedMs || 0, locked: !!own.locked }
        : null,
      finalChallenge: viewerFinalChallenge,
      finalSubmissions,
      ballot: state.phase === 'vote' && ballot
        ? (finalActive ? { picks: { ...(ballot.picks || {}) } } : { first: ballot.first, second: ballot.second })
        : null,
      categoryOffers: state.phase === 'category_pick' && viewerId === state.chooserId
        ? state.categoryOffers.slice()
        : null,
      helpUsed: !!state.helpUsed?.[viewerId],
      freeHints: !finalActive && !!viewerId && canGetFreeHint(state, viewerId),
      isFinalist,
      canFinalVote: finalActive && !isFinalist && !!state.players[viewerId]?.connected
    }
  }

  const inGame = ['category_reveal', 'submit', 'vote', 'results'].includes(state.phase)
  const winner = state.phase === 'gameover' && state.winnerId
    ? {
        id: state.winnerId,
        name: state.players[state.winnerId]?.name || state.knownNames[state.winnerId] || 'Player',
        score: state.scores[state.winnerId] || 0
      }
    : null

  return {
    kind: 'snap',
    code: state.code,
    phase: state.phase,
    round: state.round,
    version: state.version,
    maxPlayers: MAX_PLAYERS,
    targetScore: TARGET_SCORE,
    players,
    connectedCount: connectedPlayers.length,
    standings: standingsFor(state),
    hostId: session.selfId,
    phaseRemaining: remainingFromState(state),
    letterCount: (mainChallenge ? mainChallenge.letters.length : state.letters.length) || letterCountForRound(state.round || 1),
    category: inGame ? (mainChallenge ? mainChallenge.category : state.category) : null,
    letters: inGame ? (mainChallenge ? mainChallenge.letters.slice() : state.letters.slice()) : null,
    submittedCount: submitterIds.filter(id => state.submissions.some(s => s.playerId === id)).length,
    lockedCount: submitterIds.filter(id => state.submissions.some(s => s.playerId === id && s.locked)).length,
    submitterCount: submitterIds.length,
    voterCount: voterIds.length,
    entryCount: state.submissions.length,
    cancelledCount: state.submissions.filter(s => s.cancelled).length,
    entries: state.phase === 'vote' && state.publicEntries
      ? state.publicEntries.map(e => ({ id: e.id, text: e.text }))
      : null,
    votesIn: voterIds.filter(id => !!state.votes[id]).length,
    chooserId: state.phase === 'category_pick' ? state.chooserId : null,
    chooserName: state.phase === 'category_pick'
      ? (state.players[state.chooserId]?.name || state.knownNames[state.chooserId] || 'Host')
      : null,
    roundResult: state.phase === 'results' && !finalActive ? publicRoundResult(state.roundResult, state) : null,
    final: finalActive ? {
      active: true,
      intro: !!state.final.intro,
      totalLegs: state.final.challenges.length,
      finalistIds: state.final.finalistIds.slice(),
      finalists: state.final.finalistIds.map(id => ({
        id,
        name: state.players[id]?.name || state.knownNames[id] || 'Player'
      })),
      challenges: state.final.challenges.map(c => ({
        index: c.index,
        category: c.category,
        letters: c.letters.slice()
      })),
      voteChallenges: state.phase === 'vote' && Array.isArray(state.final.voteEntries)
        ? state.final.voteEntries.map(c => ({
            index: c.index,
            category: c.category,
            letters: c.letters.slice(),
            cancelledCount: c.cancelledCount || 0,
            entries: c.entries.map(e => ({ id: e.id, text: e.text }))
          }))
        : null,
      entriesLocked: finalEntriesLocked,
      entriesTotal: finalistIds.length * 2,
      voteTotals: { ...state.final.voteTotals },
      legWins: { ...state.final.legWins },
      results: state.final.results.map(publicFinalLeg),
      winnerId: state.final.winnerId || null
    } : null,
    suddenDeath: !!state.suddenDeath?.active,
    winner,
    you
  }
}

function sendPrivateToAll() {
  if (!session || session.role !== 'host' || !session.state) return
  const state = session.state
  for (const [id, p] of Object.entries(state.players)) {
    if (id === session.selfId || !p.connected) continue
    session.net.sendSnap(snapshotFor(id), id)
  }
}

function broadcast(force = false) {
  if (!session || session.role !== 'host' || !session.state) return
  const now = Date.now()
  if (!force && now - session.lastBroadcast < SNAP_MS) return
  session.lastBroadcast = now
  if (session.net) session.net.sendSnap(snapshotFor(null))
  session.snap = snapshotFor(session.selfId)
  render()
}

/* ------------------------------------------------------------------ */
/* host actions                                                        */
/* ------------------------------------------------------------------ */

function createRoom() {
  unlockAudio()
  const nameInput = document.getElementById('name')
  const name = (nameInput?.value || '').trim().slice(0, 24) || 'Host'
  saveName(name)
  const code = genCode()
  const net = openRoom({ code, id: genId(), broker: 0, fixedBroker: false })
  session = {
    role: 'host',
    code,
    name,
    net,
    selfId: net.myId,
    brokerIndex: 0,
    connected: false,
    snap: null,
    state: null,
    lastBroadcast: 0,
    lastHeartbeat: 0
  }
  session.state = createInitialState(code, session.selfId, name)
  resetRoundUi()
  lastRenderKey = ''
  lastPhaseKey = ''

  net.onIntent((msg, from) => hostIntent(from, msg))
  net.onSnap(() => {})
  net.onEvent(() => {})
  net.onOpen(broker => {
    if (!session || session.role !== 'host') return
    session.connected = true
    session.brokerIndex = clampBroker(broker)
    history.replaceState(null, '', '?room=' + code + '&b=' + session.brokerIndex)
    session.snap = snapshotFor(session.selfId)
    lastRenderKey = ''
    broadcast(true)
    sendPrivateToAll()
  })
  net.onClose(() => {
    if (!session || session.role !== 'host') return
    session.connected = false
    lastRenderKey = ''
    render()
  })

  if (hostTimer) clearInterval(hostTimer)
  hostTimer = setInterval(hostTick, 100)
  history.replaceState(null, '', '?room=' + code + '&b=0')
  session.snap = snapshotFor(session.selfId)
  render()
  broadcast(true)
}

function unusedCategories(state) {
  return CATEGORIES.filter(c => !state.usedCategories.includes(c))
}

function randomUnusedCategory(state) {
  let available = unusedCategories(state)
  if (!available.length) {
    state.usedCategories = []
    available = CATEGORIES.slice()
  }
  return shuffle(available)[0]
}

function drawCategoryOffers(state) {
  let available = unusedCategories(state)
  if (!available.length) {
    state.usedCategories = []
    available = CATEGORIES.slice()
  }
  const offers = shuffle(available).slice(0, Math.min(CATEGORY_OFFERS, available.length))
  if (offers.length >= 2 && Math.random() < RANDOM_OFFER_CHANCE) {
    offers[Math.floor(Math.random() * offers.length)] = 'Anything'
  }
  return shuffle(offers)
}

function hostStartGame() {
  unlockAudio()
  lastRoundCueKey = ''
  lastFinalChallenge = null
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'lobby') return
  if (!session.connected) { toast('Still connecting to the relay.'); return }
  if (Object.values(state.players).filter(p => p.connected).length < MIN_ENTRIES) {
    toast(`At least ${MIN_ENTRIES} players are needed to start.`)
    return
  }
  state.scores = Object.fromEntries(Object.keys(state.players).map(id => [id, 0]))
  state.round = 0
  state.previousWinnerId = null
  state.suddenDeath = null
  state.final = null
  state.winnerId = null
  state.history = []
  beginCategoryPick()
}

function beginCategoryPick() {
  const state = session.state
  state.round += 1
  state.phase = 'category_pick'
  state.category = null
  state.letters = []
  state.phaseDeadline = 0
  state.submissions = []
  state.publicEntries = null
  state.votes = {}
  state.helpUsed = {}
  state.roundResult = null
  state.lastRoundPlayerPoints = {}
  state.categoryOffers = drawCategoryOffers(state)
  let chooser = state.previousWinnerId
  if (!chooser || !state.players[chooser] || !state.players[chooser].connected) chooser = session.selfId
  state.chooserId = chooser
  state.categoryDeadline = Date.now() + CATEGORY_PICK_MS
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function pickCategoryAs(category) {
  const state = session.state
  state.category = category
  if (category !== 'Anything' && !state.usedCategories.includes(category)) state.usedCategories.push(category)
  state.lastCategory = category
  state.letters = randomLetters(letterCountForRound(state.round))
  state.phase = 'category_reveal'
  state.phaseDeadline = Date.now() + CATEGORY_REVEAL_MS
  state.submissions = []
  state.publicEntries = null
  state.votes = {}
  state.helpUsed = {}
  state.roundResult = null
  state.lastRoundPlayerPoints = {}
  state.submitSeq = 0
  state.entrySeq = 0
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function beginSubmissionRound() {
  const state = session.state
  if (state.phase !== 'category_reveal') return
  state.phase = 'submit'
  state.phaseDeadline = Date.now() + submitMsForLetters(state.letters.length)
  state.version += 1
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function pickCategoryAction(category) {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'category_pick') return
  if (snap.chooserId !== session.selfId) return
  if (!(currentYou()?.categoryOffers || []).includes(category)) return
  if (session.role === 'host') pickCategoryAs(category)
  else session.net.sendIntent({ type: 'pick-category', category }, snap.hostId)
}

function applyHelpUse(playerId) {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'submit' || state.final?.active) return
  const player = state.players[playerId]
  if (!player) return
  const free = canGetFreeHint(state, playerId)
  if (!free) {
    state.helpUsed = state.helpUsed || {}
    if (state.helpUsed[playerId]) return
    state.helpUsed[playerId] = true
    state.scores[playerId] = (state.scores[playerId] || 0) - 1
  }
  state.version += 1
  lastRenderKey = ''
  broadcast(true)
}

function duplicateKey(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function cancelDuplicateSubmissions(state) {
  const groups = new Map()
  for (const entry of state.submissions) {
    const key = (entry.challenge || 1) + '|' + duplicateKey(entry.text)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(entry)
  }
  let cancelled = 0
  for (const group of groups.values()) {
    if (group.length < 2) continue
    for (const entry of group) {
      entry.cancelled = true
      cancelled += 1
    }
  }
  return cancelled
}

function recordSubmission(state, playerId, rawText, challengeInput = null) {
  if (state.phase !== 'submit') return { error: 'Submissions are closed.' }
  if (!state.players[playerId]) return { error: 'You are not in this room.' }
  const isFinal = !!state.final?.active
  if (isFinal && state.final.intro) return { error: 'The final showdown has not started yet.' }
  if (isFinal && !state.final.finalistIds.includes(playerId)) {
    return { error: 'Only the finalists can submit in the final round.' }
  }
  const now = Date.now()
  if (now > state.phaseDeadline) return { error: 'Time is up for this round.' }
  let challenge = 1
  let letters = state.letters
  if (isFinal) {
    challenge = Number(challengeInput)
    const definition = state.final.challenges.find(c => c.index === challenge)
    if (!definition) return { error: 'That final challenge is not available.' }
    if (challenge === 2) {
      const first = state.submissions.find(s => s.playerId === playerId && s.challenge === 1)
      if (!first?.locked) return { error: 'Lock in backronym 1 before starting backronym 2.' }
    }
    letters = definition.letters
  }
  const existing = state.submissions.find(s => s.playerId === playerId && (!isFinal || s.challenge === challenge))
  if (existing?.locked) return { error: isFinal ? 'This backronym is locked in.' : 'Your submission is locked in.' }
  const valid = validateEntry(rawText, letters)
  if (!valid.ok) return { error: valid.error }
  if (existing) {
    existing.text = valid.text
    existing.seq = ++state.submitSeq
    existing.receivedAt = now
    existing.elapsedMs = submitElapsedMs(state, now)
  } else {
    state.submissions.push({
      id: 'e' + (++state.entrySeq),
      playerId,
      challenge,
      text: valid.text,
      seq: ++state.submitSeq,
      receivedAt: now,
      elapsedMs: submitElapsedMs(state, now),
      locked: false
    })
  }
  state.version += 1
  return { ok: true }
}

function lockSubmission(state, playerId, challengeInput = null) {
  if (state.phase !== 'submit') return { error: 'Submissions are closed.' }
  if (!state.players[playerId]) return { error: 'You are not in this room.' }
  const isFinal = !!state.final?.active
  if (isFinal && state.final.intro) return { error: 'The final showdown has not started yet.' }
  if (isFinal && !state.final.finalistIds.includes(playerId)) {
    return { error: 'Only the finalists can lock a submission in the final round.' }
  }
  if (Date.now() > state.phaseDeadline) return { error: 'Time is up for this round.' }
  let challenge = 1
  if (isFinal) {
    challenge = Number(challengeInput)
    if (!state.final.challenges.some(c => c.index === challenge)) {
      return { error: 'That final challenge is not available.' }
    }
  }
  const entry = state.submissions.find(s => s.playerId === playerId && (!isFinal || s.challenge === challenge))
  if (!entry) return { error: 'Submit a backronym before locking it in.' }
  if (entry.locked) return { ok: true }
  entry.locked = true
  state.version += 1
  return { ok: true }
}

function applyHostSubmit(playerId, text, challenge = null) {
  if (!session || session.role !== 'host') return
  const state = session.state
  const result = recordSubmission(state, playerId, text, challenge)
  if (!result.ok) { toast(result.error); return }
  session.net.sendSnap(snapshotFor(playerId), playerId)
  lastRenderKey = ''
  broadcast(true)
}

function applyHostLock(playerId, challenge = null) {
  if (!session || session.role !== 'host') return
  const state = session.state
  const result = lockSubmission(state, playerId, challenge)
  if (!result.ok) { toast(result.error); return }
  session.net.sendSnap(snapshotFor(playerId), playerId)
  lastRenderKey = ''
  broadcast(true)
}

function submitMyEntry(raw) {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'submit') return
  const own = currentYou()?.submission
  if (own?.locked) { toast('Your submission is locked in.'); return }
  const valid = validateEntry(raw, snap.letters)
  if (!valid.ok) { toast(valid.error); return }
  const final = !!snap.final?.active
  const challenge = final ? currentYou()?.finalChallenge : null
  if (final && !challenge) { toast('Both backronyms are locked in.'); return }
  playCue(own ? 'edit' : 'submit')
  ui.draft = valid.text
  ui.editingSubmission = false
  if (session.role === 'host') applyHostSubmit(session.selfId, valid.text, challenge)
  else {
    session.net.sendIntent({ type: 'submit', text: valid.text, challenge }, snap.hostId)
    lastRenderKey = ''
    render()
  }
}

function lockMySubmission() {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'submit') return
  if (!currentYou()?.submission) { toast('Submit a backronym first.'); return }
  if (currentYou()?.submission?.locked) return
  const final = !!snap.final?.active
  const challenge = final ? currentYou()?.finalChallenge : null
  if (final && !challenge) return
  playCue('lock')
  if (session.role === 'host') applyHostLock(session.selfId, challenge)
  else session.net.sendIntent({ type: 'lock', challenge }, snap.hostId)
}

function startEditSubmission() {
  const snap = currentSnap()
  const own = currentYou()?.submission
  if (!session || !snap || snap.phase !== 'submit' || !own || own.locked) return
  ui.draft = own.text
  ui.editingSubmission = true
  lastRenderKey = ''
  render()
}

function cancelEditSubmission() {
  ui.editingSubmission = false
  ui.draft = ''
  lastRenderKey = ''
  render()
}

function closeSubmit() {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'submit') return
  if (state.final?.active) {
    if (state.final.intro) return
    closeFinalSubmit()
    return
  }
  const cancelledCount = cancelDuplicateSubmissions(state)
  const activeEntries = state.submissions.filter(s => !s.cancelled)
  if (activeEntries.length === 0) {
    state.phase = 'results'
    state.phaseDeadline = 0
    state.roundResult = {
      skipped: true,
      reason: cancelledCount > 0
        ? 'All submissions were identical and cancelled each other out.'
        : 'No backronyms were submitted.',
      cancelledCount,
      entries: [],
      ballots: 0,
      winnerBonus: 0,
      winnerPlayerId: null
    }
    state.previousWinnerId = null
    state.lastRoundPlayerPoints = {}
    state.version += 1
    lastRenderKey = ''
    sendPrivateToAll()
    broadcast(true)
    return
  }
  state.publicEntries = shuffle(activeEntries.map(s => ({ id: s.id, text: s.text })))
  if (activeEntries.length === 1) {
    // Only one valid entry: it wins the round automatically, with no vote.
    state.votes = {}
    const result = scoreRound({
      entries: activeEntries,
      votes: {},
      fastestEntryId: null,
      letterCount: state.letters.length
    })
    result.cancelledCount = cancelledCount
    finishRound(result)
    return
  }
  state.phase = 'vote'
  state.votes = {}
  state.phaseDeadline = Date.now() + VOTE_MS
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function requiredFinalChallenges(state) {
  return (state.final?.voteEntries || []).filter(c => c.entries.length >= 2)
}

function finalBallotError(state, playerId, ballot) {
  if (!state.players[playerId]) return 'You are not in this room.'
  if (state.final?.finalistIds.includes(playerId)) {
    return 'Only the remaining players can vote in the final round.'
  }
  if (state.votes[playerId]) return 'Your votes are already locked in.'
  if (Date.now() > state.phaseDeadline) return 'Time is up for voting.'
  const needed = requiredFinalChallenges(state)
  if (!needed.length) return ''
  if (!ballot || typeof ballot !== 'object' || !ballot.picks || typeof ballot.picks !== 'object') {
    return 'Pick a winner for each challenge.'
  }
  for (const challenge of needed) {
    const pick = ballot.picks[challenge.index] ?? ballot.picks[String(challenge.index)]
    if (!pick || !challenge.entries.some(e => e.id === pick)) {
      return 'Pick a winner for each challenge.'
    }
  }
  return ''
}

function ballotError(state, playerId, ballot) {
  if (!state.players[playerId]) return 'You are not in this room.'
  if (state.final?.active) return finalBallotError(state, playerId, ballot)
  if (state.votes[playerId]) return 'Your votes are already locked in.'
  if (Date.now() > state.phaseDeadline) return 'Time is up for voting.'
  const entryIds = (state.publicEntries || []).map(e => e.id)
  const own = state.submissions.find(s => s.playerId === playerId)?.id || null
  if (!isValidBallot(ballot, entryIds, own)) {
    return entryIds.length <= 2
      ? 'Pick a 1st place backronym. You cannot vote for your own entry.'
      : 'Pick a 1st place and a 2nd place backronym. Neither can be your own entry.'
  }
  return ''
}

function applyHostVote(playerId, ballot) {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'vote') return
  const error = ballotError(state, playerId, ballot)
  if (error) { toast(error); return }
  const player = state.players[playerId]
  if (!player) return
  player.lastSeen = Date.now()
  state.votes[playerId] = state.final?.active
    ? { picks: { ...ballot.picks } }
    : { first: ballot.first, second: ballot.second || null }
  state.version += 1
  session.net.sendSnap(snapshotFor(playerId), playerId)
  broadcast(true)
}

function submitMyBallot() {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'vote') return
  if (snap.final?.active) {
    const needed = (snap.final.voteChallenges || []).filter(c => c.entries.length >= 2)
    const picks = {}
    for (const challenge of needed) picks[challenge.index] = ui.finalPicks[challenge.index] || null
    const complete = needed.every(c => picks[c.index] && c.entries.some(e => e.id === picks[c.index]))
    if (!complete) { toast('Pick a winner for each challenge.'); return }
    const ballot = { picks }
    playCue('vote')
    if (session.role === 'host') applyHostVote(session.selfId, ballot)
    else session.net.sendIntent({ type: 'vote', ballot }, snap.hostId)
    return
  }
  const entryIds = (snap.entries || []).map(e => e.id)
  const firstOnly = entryIds.length <= 2
  const ballot = { first: ui.voteFirst, second: firstOnly ? null : ui.voteSecond }
  const own = currentYou()?.ownEntryId || null
  if (!isValidBallot(ballot, entryIds, own)) {
    toast(firstOnly
      ? 'Pick a 1st place backronym. You cannot vote for your own entry.'
      : 'Pick a 1st place and a 2nd place backronym. Neither can be your own entry.')
    return
  }
  playCue('vote')
  if (session.role === 'host') applyHostVote(session.selfId, ballot)
  else session.net.sendIntent({ type: 'vote', ballot }, snap.hostId)
}

function closeVote() {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'vote') return
  if (state.final?.active) {
    finishFinalVote(state.votes)
    return
  }
  const entries = state.submissions.filter(s => !s.cancelled)
  const fastest = entries.slice().sort((a, b) => a.seq - b.seq)[0]
  const result = scoreRound({
    entries,
    votes: state.votes,
    fastestEntryId: fastest ? fastest.id : null,
    letterCount: state.letters.length
  })
  result.cancelledCount = state.submissions.filter(s => s.cancelled).length
  finishRound(result)
}

function finishRound(result) {
  const state = session.state
  for (const [playerId, pts] of Object.entries(result.playerPoints)) {
    state.scores[playerId] = (state.scores[playerId] || 0) + pts
  }
  state.roundResult = result
  state.lastRoundPlayerPoints = result.playerPoints
  state.previousWinnerId = result.winnerPlayerId
  state.phase = 'results'
  state.phaseDeadline = 0
  state.history.push({
    round: state.round,
    category: state.category,
    letters: state.letters.slice(),
    winnerEntryId: result.winnerEntryId,
    scores: { ...state.scores }
  })
  state.version += 1
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function startFinalShowdown(standings) {
  const state = session.state
  const connected = standings.filter(s => state.players[s.id]?.connected)
  const pool = connected.length >= 2 ? connected : standings
  const finalistIds = pool.slice(0, 2).map(s => s.id)
  if (finalistIds.length < 2) {
    state.winnerId = standings[0]?.id || null
    state.phase = 'gameover'
    state.version += 1
    lastRenderKey = ''
    sendPrivateToAll()
    broadcast(true)
    return
  }
  state.final = {
    active: true,
    intro: true,
    finalistIds,
    challenges: [],
    voteEntries: null,
    results: [],
    voteTotals: Object.fromEntries(finalistIds.map(id => [id, 0])),
    legWins: Object.fromEntries(finalistIds.map(id => [id, 0])),
    winnerId: null
  }
  state.roundResult = null
  state.suddenDeath = null
  startFinalChallenges()
}

function startFinalChallenges() {
  const state = session.state
  const f = state.final
  const challenges = []
  for (let index = 1; index <= 2; index++) {
    let category = drawCategoryOffers(state)[0]
    if (category === 'Anything') category = randomUnusedCategory(state)
    if (!state.usedCategories.includes(category)) state.usedCategories.push(category)
    state.lastCategory = category
    const letters = randomLetters(letterCountForRound((state.round || 0) + index))
    challenges.push({ index, category, letters })
  }
  f.challenges = challenges
  f.voteEntries = null
  f.results = []
  state.category = challenges[0].category
  state.letters = challenges[0].letters.slice()
  state.phase = 'submit'
  state.phaseDeadline = 0
  state.submissions = []
  state.publicEntries = null
  state.votes = {}
  state.helpUsed = {}
  state.roundResult = null
  state.lastRoundPlayerPoints = {}
  state.submitSeq = 0
  state.entrySeq = 0
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function beginFinalShowdown() {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'submit' || !state.final?.active || !state.final.intro) return
  state.final.intro = false
  state.phaseDeadline = Date.now() + FINAL_SUBMIT_MS
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function closeFinalSubmit() {
  const state = session.state
  const f = state.final
  cancelDuplicateSubmissions(state)
  let needsVote = false
  const voteEntries = f.challenges.map(challenge => {
    const all = state.submissions.filter(s => s.challenge === challenge.index)
    const active = all.filter(s => !s.cancelled)
    if (active.length >= 2) needsVote = true
    return {
      index: challenge.index,
      category: challenge.category,
      letters: challenge.letters.slice(),
      cancelledCount: all.filter(s => s.cancelled).length,
      entries: shuffle(active.map(e => ({ id: e.id, text: e.text })))
    }
  })
  if (!needsVote || !eligibleVoterIds(state).length) {
    finishFinalVote({})
    return
  }
  f.voteEntries = voteEntries
  state.phase = 'vote'
  state.votes = {}
  state.phaseDeadline = Date.now() + VOTE_MS
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function finishFinalVote(votes) {
  const state = session.state
  const f = state.final
  for (const challenge of f.challenges) {
    const all = state.submissions.filter(s => s.challenge === challenge.index)
    const active = all.filter(s => !s.cancelled).sort((a, b) => a.seq - b.seq)
    const tally = Object.fromEntries(f.finalistIds.map(id => [id, 0]))
    const entryVotes = Object.fromEntries(active.map(e => [e.id, 0]))
    let counted = 0
    if (active.length >= 2) {
      for (const ballot of Object.values(votes || {})) {
        const pick = ballot?.picks?.[challenge.index] ?? ballot?.picks?.[String(challenge.index)]
        const entry = active.find(e => e.id === pick)
        if (!entry) continue
        tally[entry.playerId] = (tally[entry.playerId] || 0) + 1
        entryVotes[entry.id] = (entryVotes[entry.id] || 0) + 1
        counted += 1
      }
    }
    let legWinnerId = null
    if (active.length === 1) {
      // Only one finalist submitted a valid backronym: they automatically get every eligible vote.
      legWinnerId = active[0].playerId
      const autoVotes = eligibleVoterIds(state).length
      tally[legWinnerId] = (tally[legWinnerId] || 0) + autoVotes
      entryVotes[active[0].id] = (entryVotes[active[0].id] || 0) + autoVotes
      counted += autoVotes
    } else if (active.length >= 2) {
      const ranked = f.finalistIds.slice().sort((a, b) => (tally[b] || 0) - (tally[a] || 0))
      if ((tally[ranked[0]] || 0) > (tally[ranked[1]] || 0)) legWinnerId = ranked[0]
    }
    for (const id of f.finalistIds) {
      f.voteTotals[id] = (f.voteTotals[id] || 0) + (tally[id] || 0)
    }
    if (legWinnerId) f.legWins[legWinnerId] = (f.legWins[legWinnerId] || 0) + 1
    f.results.push({
      leg: challenge.index,
      category: challenge.category,
      letters: challenge.letters.slice(),
      ballots: counted,
      cancelledCount: all.filter(s => s.cancelled).length,
      entries: active.map(e => ({
        id: e.id,
        playerId: e.playerId,
        text: e.text,
        votes: entryVotes[e.id] || 0,
        winner: e.playerId === legWinnerId
      })),
      legWinnerId,
      voteTotals: { ...f.voteTotals },
      legWins: { ...f.legWins }
    })
  }
  f.voteEntries = null
  state.publicEntries = null
  state.votes = {}
  state.phaseDeadline = 0
  state.roundResult = null
  finalizeFinalShowdown()
}

function finalizeFinalShowdown() {
  const state = session.state
  const f = state.final
  const [a, b] = f.finalistIds
  const votesA = f.voteTotals[a] || 0
  const votesB = f.voteTotals[b] || 0
  const legsA = f.legWins[a] || 0
  const legsB = f.legWins[b] || 0
  const scoreA = state.scores[a] || 0
  const scoreB = state.scores[b] || 0
  let winnerId = a
  if (votesB !== votesA) winnerId = votesB > votesA ? b : a
  else if (legsB !== legsA) winnerId = legsB > legsA ? b : a
  else if (scoreB !== scoreA) winnerId = scoreB > scoreA ? b : a
  f.winnerId = winnerId
  state.winnerId = winnerId
  state.phase = 'gameover'
  state.phaseDeadline = 0
  state.version += 1
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function continueAfterResults() {
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'results') return

  if (state.suddenDeath?.active) {
    const candidates = state.suddenDeath.playerIds
    if (!state.roundResult?.skipped) {
      const best = Math.max(...candidates.map(id => state.lastRoundPlayerPoints[id] || 0))
      const roundLeaders = candidates.filter(id => (state.lastRoundPlayerPoints[id] || 0) === best)
      if (best > 0 && roundLeaders.length === 1) {
        state.winnerId = roundLeaders[0]
        state.phase = 'gameover'
        state.version += 1
        lastRenderKey = ''
        sendPrivateToAll()
        broadcast(true)
        return
      }
      if (roundLeaders.length) state.suddenDeath = { active: true, playerIds: roundLeaders }
    }
    beginCategoryPick()
    return
  }

  if (!state.roundResult?.skipped) {
    const standings = standingsFor(state)
    const topScore = standings[0]?.score || 0
    if (topScore >= TARGET_SCORE) {
      startFinalShowdown(standings)
      return
    }
  }

  beginCategoryPick()
}

function playAgain() {
  lastRoundCueKey = ''
  lastFinalChallenge = null
  if (!session || session.role !== 'host') return
  const state = session.state
  if (state.phase !== 'gameover') return
  state.scores = Object.fromEntries(Object.keys(state.players).map(id => [id, 0]))
  state.phase = 'lobby'
  state.round = 0
  state.categoryOffers = []
  state.chooserId = null
  state.categoryDeadline = 0
  state.category = null
  state.letters = []
  state.phaseDeadline = 0
  state.submissions = []
  state.publicEntries = null
  state.votes = {}
  state.helpUsed = {}
  state.roundResult = null
  state.previousWinnerId = null
  state.lastRoundPlayerPoints = {}
  state.suddenDeath = null
  state.final = null
  state.winnerId = null
  state.history = []
  state.version += 1
  resetRoundUi()
  lastRenderKey = ''
  sendPrivateToAll()
  broadcast(true)
}

function eligibleVoterIds(state) {
  const connected = Object.entries(state.players).filter(([, p]) => p.connected).map(([id]) => id)
  if (state.final?.active) return connected.filter(id => !state.final.finalistIds.includes(id))
  return connected
}

function allConnectedLocked(state) {
  if (state.final?.active) {
    const ids = state.final.finalistIds
    const challenges = state.final.challenges || []
    return ids.length > 0 && challenges.length > 0 && ids.every(id =>
      challenges.every(c => state.submissions.some(s => s.playerId === id && s.challenge === c.index && s.locked))
    )
  }
  const connected = Object.entries(state.players).filter(([, p]) => p.connected)
  if (!connected.length) return false
  return connected.every(([id]) => state.submissions.some(s => s.playerId === id && s.locked))
}

function allConnectedVoted(state) {
  const ids = eligibleVoterIds(state)
  if (!ids.length) return false
  return ids.every(id => !!state.votes[id])
}

function hostTick() {
  if (!session || session.role !== 'host') return
  const state = session.state
  const now = Date.now()

  if (state.phase === 'category_pick') {
    if (now >= state.categoryDeadline && state.chooserId !== session.selfId) {
      state.chooserId = session.selfId
      state.categoryDeadline = now + CATEGORY_PICK_MS
      state.version += 1
      lastRenderKey = ''
      sendPrivateToAll()
      broadcast(true)
    } else {
      broadcast()
    }
  } else if (state.phase === 'category_reveal') {
    if (now >= state.phaseDeadline) beginSubmissionRound()
    else broadcast()
  } else if (state.phase === 'submit') {
    if (state.final?.intro) broadcast()
    else if (now >= state.phaseDeadline || allConnectedLocked(state)) closeSubmit()
    else broadcast()
  } else if (state.phase === 'vote') {
    if (now >= state.phaseDeadline || allConnectedVoted(state)) closeVote()
    else broadcast()
  }

  if (now - session.lastHeartbeat > HEARTBEAT_MS) {
    session.lastHeartbeat = now
    broadcast(true)
  }

  let changed = false
  for (const [id, p] of Object.entries(state.players)) {
    if (id === session.selfId) { p.connected = true; p.lastSeen = now; continue }
    if (!p.connected) {
      if (now - (p.lastSeen || 0) > STALE_MS) {
        state.knownNames[id] = p.name || state.knownNames[id] || 'Player'
        delete state.players[id]
        if (state.phase === 'category_pick' && state.chooserId === id) {
          state.chooserId = session.selfId
          state.categoryDeadline = now + CATEGORY_PICK_MS
        }
        changed = true
      }
    } else if (now - (p.lastSeen || 0) > DISCONNECT_MS) {
      p.connected = false
      changed = true
    }
  }
  if (changed) {
    state.version += 1
    lastRenderKey = ''
    sendPrivateToAll()
    broadcast(true)
  }
}

/* ------------------------------------------------------------------ */
/* host intents                                                        */
/* ------------------------------------------------------------------ */

function hostIntent(rawPeerId, msg) {
  if (!session || session.role !== 'host' || !msg || typeof msg !== 'object') return
  const peerId = String(rawPeerId || '')
  if (!peerId) return
  const state = session.state
  const net = session.net

  if (msg.type === 'join') {
    const name = String(msg.name || 'Guest').slice(0, 24).trim() || 'Guest'
    let player = state.players[peerId]
    if (!player) {
      if (Object.keys(state.players).length >= MAX_PLAYERS) {
        net.sendEvent({ kind: 'room_full', max: MAX_PLAYERS }, peerId)
        return
      }
      player = state.players[peerId] = { name, connected: true, isHost: false, lastSeen: Date.now() }
      if (state.scores[peerId] == null) state.scores[peerId] = 0
    } else {
      player.name = name
      player.connected = true
    }
    player.lastSeen = Date.now()
    state.knownNames[peerId] = name
    state.version += 1
    net.sendSnap(snapshotFor(peerId), peerId)
    lastRenderKey = ''
    broadcast(true)
  } else if (msg.type === 'ping') {
    const player = state.players[peerId]
    if (player) {
      player.lastSeen = Date.now()
      if (!player.connected) {
        player.connected = true
        state.version += 1
        broadcast(true)
      }
    }
  } else if (msg.type === 'leave') {
    const player = state.players[peerId]
    if (!player) return
    state.knownNames[peerId] = player.name || state.knownNames[peerId] || 'Player'
    delete state.players[peerId]
    if (state.phase === 'category_pick' && state.chooserId === peerId) {
      state.chooserId = session.selfId
      state.categoryDeadline = Date.now() + CATEGORY_PICK_MS
    }
    state.version += 1
    lastRenderKey = ''
    sendPrivateToAll()
    broadcast(true)
  } else if (msg.type === 'help') {
    if (state.phase !== 'submit') return
    const player = state.players[peerId]
    if (!player) return
    player.lastSeen = Date.now()
    applyHelpUse(peerId)
  } else if (msg.type === 'submit') {
    if (state.phase !== 'submit') return
    const player = state.players[peerId]
    if (!player) return
    player.lastSeen = Date.now()
    const result = recordSubmission(state, peerId, msg.text, msg.challenge)
    if (!result.ok) {
      net.sendEvent({ kind: 'notice', message: result.error }, peerId)
      return
    }
    net.sendSnap(snapshotFor(peerId), peerId)
    lastRenderKey = ''
    broadcast(true)
  } else if (msg.type === 'lock') {
    if (state.phase !== 'submit') return
    const player = state.players[peerId]
    if (!player) return
    player.lastSeen = Date.now()
    const result = lockSubmission(state, peerId, msg.challenge)
    if (!result.ok) {
      net.sendEvent({ kind: 'notice', message: result.error }, peerId)
      return
    }
    net.sendSnap(snapshotFor(peerId), peerId)
    lastRenderKey = ''
    broadcast(true)
  } else if (msg.type === 'vote') {
    if (state.phase !== 'vote') return
    const player = state.players[peerId]
    if (!player) return
    player.lastSeen = Date.now()
    const error = ballotError(state, peerId, msg.ballot)
    if (error) {
      net.sendEvent({ kind: 'notice', message: error }, peerId)
      return
    }
    state.votes[peerId] = state.final?.active
      ? { picks: { ...msg.ballot.picks } }
      : { first: msg.ballot.first, second: msg.ballot.second || null }
    state.version += 1
    net.sendSnap(snapshotFor(peerId), peerId)
    lastRenderKey = ''
    broadcast(true)
  } else if (msg.type === 'react') {
    if (state.phase !== 'submit' && state.phase !== 'vote') return
    const player = state.players[peerId]
    if (!player) return
    if (state.phase === 'vote') {
      if (state.final?.active) {
        const isFinalist = state.final.finalistIds.includes(peerId)
        if (!isFinalist && !state.votes[peerId]) return
      } else if (!state.votes[peerId]) {
        return
      }
    } else if (state.final?.active) {
      if (state.final.intro) return
      if (state.final.finalistIds.includes(peerId) && currentFinalChallengeFor(state, peerId) != null) return
    } else if (!state.submissions.some(s => s.playerId === peerId && s.locked)) {
      return
    }
    if (!REACTIONS.some(r => r.emoji === msg.emoji)) return
    player.lastSeen = Date.now()
    const now = Date.now()
    if (!session.lastReactionBy) session.lastReactionBy = {}
    if (now - (session.lastReactionBy[peerId] || 0) < MIN_REACTION_GAP) return
    session.lastReactionBy[peerId] = now
    const name = player.name || state.knownNames[peerId] || 'Player'
    showReaction(msg.emoji, name)
    net.sendEvent({ kind: 'reaction', emoji: msg.emoji, name })
  } else if (msg.type === 'pick-category') {
    if (state.phase !== 'category_pick') return
    const player = state.players[peerId]
    if (!player) return
    player.lastSeen = Date.now()
    if (peerId !== state.chooserId) return
    if (!state.categoryOffers.includes(msg.category)) return
    pickCategoryAs(msg.category)
  }
}

/* ------------------------------------------------------------------ */
/* player networking                                                   */
/* ------------------------------------------------------------------ */

function joinRoomAsPlayer(prefill = {}) {
  unlockAudio()
  const nameEl = document.getElementById('name')
  const codeEl = document.getElementById('code')
  const name = (prefill.name || nameEl?.value || '').trim().slice(0, 24) || 'Guest'
  const code = String(prefill.code || codeEl?.value || '').trim().toUpperCase()
  if (code.length < 4) { toast('Enter the room code'); return }
  saveName(name)
  const rec = loadPlayerRecord(code)
  const myPlayerId = prefill.id || rec?.id || genId()
  const params = new URLSearchParams(location.search)
  const broker = prefill.broker != null
    ? clampBroker(prefill.broker)
    : (params.get('b') != null ? clampBroker(params.get('b')) : 0)
  const fixedBroker = prefill.fixedBroker != null
    ? !!prefill.fixedBroker
    : params.get('b') != null
  const net = openRoom({ code, id: myPlayerId, broker, fixedBroker })

  session = {
    role: 'player',
    code,
    name,
    net,
    selfId: net.myId,
    broker,
    snap: null,
    you: null,
    snapAt: 0,
    joined: false,
    hostGone: false,
    full: false,
    joinSlow: false,
    startedAt: Date.now(),
    lastSnapTime: 0,
    lastNudge: 0,
    netConnected: false,
    retry: null,
    ping: null,
    watch: null
  }
  savePlayerRecord(code, name, myPlayerId)
  resetRoundUi()
  lastRenderKey = ''
  lastPhaseKey = ''
  closeScanner()
  history.replaceState(null, '', '?room=' + code + (broker ? '&b=' + broker : ''))

  net.onSnap(snap => applySnapshot(snap))
  net.onEvent(evt => {
    if (!session || session.role !== 'player' || !evt) return
    if (evt.kind === 'session_ended') {
      session.hostGone = true
      render()
    } else if (evt.kind === 'room_full') {
      session.full = true
      if (session.retry) { clearInterval(session.retry); session.retry = null }
      render()
    } else if (evt.kind === 'notice') {
      toast(evt.message || 'That did not work.')
    } else if (evt.kind === 'reaction') {
      showReaction(evt.emoji, evt.name)
    }
  })
  net.onIntent(() => {})
  net.onOpen(() => {
    if (!session || session.role !== 'player') return
    session.netConnected = true
    playerSayHello()
    render()
  })
  net.onClose(() => {
    if (!session || session.role !== 'player') return
    session.netConnected = false
  })

  setTimeout(playerSayHello, 400)
  session.retry = setInterval(() => {
    if (!session || session.role !== 'player' || session.hostGone || session.full) return
    if (!session.joined) playerSayHello()
  }, 2500)
  session.ping = setInterval(() => {
    if (!session || session.role !== 'player' || session.hostGone || session.full) return
    session.net.sendIntent({ type: 'ping' }, session.snap?.hostId)
  }, 4000)
  session.watch = setInterval(checkHostAlive, 1000)
  render()
}

function playerSayHello() {
  if (!session || session.role !== 'player' || session.hostGone || session.full) return
  const msg = { type: 'join', name: session.name }
  if (session.snap?.hostId) session.net.sendIntent(msg, session.snap.hostId)
  else session.net.sendIntent(msg)
}

function applySnapshot(snap) {
  if (!session || session.role !== 'player' || session.full || !snap || typeof snap !== 'object') return
  if (session.hostGone) session.hostGone = false
  const prev = session.snap
  const prevFinal = !!prev?.final?.active
  const nextFinal = !!snap.final?.active
  if (prev && (prev.round !== snap.round || prev.phase !== snap.phase || prevFinal !== nextFinal)) {
    ui.voteFirst = null
    ui.voteSecond = null
    ui.finalPicks = {}
    ui.editingSubmission = false
    if (snap.phase === 'submit') {
      ui.draft = ''
      ui.helpOpen = false
      ui.helpWords = []
      ui.helpUsed = false
      ui.helpFree = false
    }
  }
  if (prev && (prev.round !== snap.round || prevFinal !== nextFinal)) {
    session.you = null
  }
  if (snap.you) session.you = snap.you
  const wasJoined = session.joined
  session.snap = snap
  session.snapAt = performance.now()
  session.lastSnapTime = Date.now()
  session.joinSlow = false
  session.joined = Array.isArray(snap.players) && snap.players.some(p => p.id === session.selfId)
  if (wasJoined && !session.joined) playerSayHello()
  render()
}

function checkHostAlive() {
  if (!session || session.role !== 'player' || session.hostGone || session.full) return
  if (!session.joined) {
    if (!session.joinSlow && Date.now() - session.startedAt > 12000) {
      session.joinSlow = true
      render()
    }
    return
  }
  if (document.hidden || !session.lastSnapTime) return
  const stale = Date.now() - session.lastSnapTime
  if (stale < 8000) return
  if (Date.now() - (session.lastNudge || 0) > 2500) {
    session.lastNudge = Date.now()
    playerSayHello()
  }
  if (stale > 30000) {
    session.hostGone = true
    render()
  }
}

function resumePlayer() {
  if (!session || session.role !== 'player' || session.hostGone || session.full) return
  session.lastSnapTime = Date.now()
  session.lastNudge = Date.now()
  playerSayHello()
}

/* ------------------------------------------------------------------ */
/* leaving                                                             */
/* ------------------------------------------------------------------ */

function leaveRoom() {
  if (!session) { renderHome(); return }
  const old = session
  try {
    if (old.net) {
      if (old.role === 'host') old.net.sendEvent({ kind: 'session_ended', reason: 'host_left' })
      else old.net.sendIntent({ type: 'leave' }, old.snap?.hostId)
      const net = old.net
      setTimeout(() => { try { net.close() } catch (e) {} }, 250)
    }
  } catch (e) {}
  if (hostTimer) { clearInterval(hostTimer); hostTimer = null }
  if (old.retry) clearInterval(old.retry)
  if (old.watch) clearInterval(old.watch)
  if (old.ping) clearInterval(old.ping)
  try { if (old.role === 'player') localStorage.removeItem(playerKey(old.code)) } catch (e) {}
  session = null
  resetRoundUi()
  lastRenderKey = ''
  lastPhaseKey = ''
  audioPhaseKey = ''
  stopMusic()
  history.replaceState(null, '', location.pathname)
  renderHome()
}

/* ------------------------------------------------------------------ */
/* render helpers                                                      */
/* ------------------------------------------------------------------ */

function playerListHtml(snap) {
  return snap.players.map(p => {
    const status = p.connected ? '' : '<span class="offline">offline</span>'
    return `
      <li class="player-row ${p.connected ? '' : 'is-offline'} ${p.id === myId() ? 'is-me' : ''}">
        <span class="avatar">${esc(initials(p.name))}</span>
        <span class="player-name">${esc(p.name)}${p.id === myId() ? ' <em>You</em>' : ''}${p.isHost ? ' <em>Host</em>' : ''}</span>
        ${status}
      </li>`
  }).join('')
}

function standingsHtml(snap, showGoal = false) {
  return `<ol class="standings">${snap.standings.map((p, index) => `
    <li class="stand-row ${p.id === myId() ? 'is-me' : ''} ${p.connected ? '' : 'is-offline'}">
      <span class="rank">${index + 1}</span>
      <span class="avatar small">${esc(initials(p.name))}</span>
      <span class="stand-name">${esc(p.name)}${p.isHost ? ' <em>Host</em>' : ''}</span>
      <span class="stand-score">${p.score}${showGoal ? `<small> / ${snap.targetScore}</small>` : ''}</span>
    </li>`).join('')}</ol>`
}

function timerBlock() {
  return `
    <div class="timer" data-timer>
      <div class="timer-head"><span class="timer-num" data-time-num>--</span><span class="timer-unit">sec</span></div>
      <div class="timer-track"><div class="timer-fill"></div></div>
    </div>`
}

function topbarHtml(snap) {
  return `
    <header class="topbar">
      <div class="brand-small"><span class="brand-mark">A</span><span class="brand-word">Acrobattle</span></div>
      <div class="topbar-chips">
        <span class="chip">${snap.final?.active ? 'Final' : `Round ${snap.round}`}</span>
        <span class="chip soft">${snap.letterCount} letters</span>
      </div>
      <button class="btn ghost tiny" data-action="leave">Leave</button>
    </header>`
}

function entryCardText(entry, label = '') {
  return `<p class="entry-text">${label ? `<span class="entry-label">${esc(label)}</span>` : ''}${renderEntryText(entry.text)}</p>`
}

function draftStatus(text, letters) {
  if (!String(text || '').trim()) {
    return { ok: true, message: `Write ${letters.length} words. Each one starts with ${letters.join(' · ')}.` }
  }
  const check = validateEntry(text, letters)
  if (check.ok) return { ok: true, message: 'Looks good. Ready to submit.' }
  return { ok: false, message: check.error }
}

/* ------------------------------------------------------------------ */
/* screens                                                             */
/* ------------------------------------------------------------------ */

function renderConnecting() {
  const key = `connecting|${session.netConnected ? 'on' : 'off'}|${session.joinSlow ? 'slow' : 'fast'}`
  if (lastRenderKey === key) return
  lastRenderKey = key
  app.innerHTML = `
    <div class="screen center-screen">
      <div class="panel message-card">
        <div class="spinner" aria-hidden="true"></div>
        <div class="eyebrow">Room ${esc(session.code)}</div>
        <h2>${session.netConnected ? 'Finding the host...' : 'Connecting to the relay...'}</h2>
        <p>${session.joinSlow
          ? 'Still looking for this room. Check the code, or ask the host to show the QR again.'
          : 'Your phone is joining the room. This usually takes a moment.'}</p>
        <button class="btn ghost" data-action="leave">Cancel</button>
      </div>
    </div>`
}

function renderFull() {
  if (lastRenderKey === 'full') return
  lastRenderKey = 'full'
  app.innerHTML = `
    <div class="screen center-screen">
      <div class="panel message-card">
        <div class="big-icon">🚪</div>
        <div class="eyebrow">Room ${esc(session.code)}</div>
        <h2>This room is full</h2>
        <p>The host set the limit to ${MAX_PLAYERS} players. Ask them to free a spot, then try again.</p>
        <button class="btn primary" data-action="leave">Back to home</button>
      </div>
    </div>`
}

function renderHostGone() {
  if (lastRenderKey === 'host-gone') return
  lastRenderKey = 'host-gone'
  app.innerHTML = `
    <div class="screen center-screen">
      <div class="panel message-card">
        <div class="big-icon">👋</div>
        <h2>The host left</h2>
        <p>This session has ended. Start a new room when everyone is ready for another game.</p>
        <button class="btn primary" data-action="leave">Back to home</button>
      </div>
    </div>`
}

function renderLobby(snap) {
  const isHost = session.role === 'host'
  const connected = isHost ? session.connected : session.netConnected
  const connectedCount = snap.connectedCount
  const canStart = connectedCount >= MIN_ENTRIES && connected
  const hostJoinPanel = isHost
    ? `
      <section class="panel join-panel">
        <div class="eyebrow">Room code</div>
        <div class="room-code" aria-label="Room code ${esc(snap.code)}">${esc(snap.code)}</div>
        <button class="qr-box" data-action="show-qr" aria-label="Show the full-size room QR code">
          <div id="qr" class="qr-code"></div>
        </button>
        <p class="hint center">Scan with a phone camera, or enter the code at this site.</p>
        <div class="relay-pill ${connected ? 'live' : 'waiting'}">
          <span class="dot"></span>${connected ? 'Relay live' : 'Connecting to relay...'}
        </div>
      </section>`
    : `
      <section class="panel join-panel player-joined-panel">
        <div class="big-check">✓</div>
        <div class="eyebrow">You're in</div>
        <h2>Room ${esc(snap.code)}</h2>
        <p class="hint center">Keep this tab open. If your phone sleeps, come back here and you'll rejoin automatically.</p>
        <div class="relay-pill ${connected ? 'live' : 'waiting'}"><span class="dot"></span>${connected ? 'Connected' : 'Connecting...'}</div>
      </section>`

  return `
    <div class="screen lobby">
      <header class="topbar lobby-topbar">
        <div class="brand-small"><span class="brand-mark">A</span><span class="brand-word">Acrobattle</span></div>
        <button class="btn ghost tiny" data-action="leave">Leave</button>
      </header>
      <div class="lobby-grid">
        ${hostJoinPanel}
        <section class="panel players-panel">
          <div class="panel-head">
            <div><div class="eyebrow">Lobby</div><h2>Players</h2></div>
            <span class="count-pill">${snap.players.length} / ${snap.maxPlayers}</span>
          </div>
          <ul class="player-list">${playerListHtml(snap)}</ul>
          ${isHost ? `
            <button class="btn primary big start-btn" data-action="start-game" ${canStart ? '' : 'disabled'}>Start game</button>
            <p class="hint center">${connectedCount < MIN_ENTRIES
              ? `At least ${MIN_ENTRIES} players are needed to start.`
              : !connected ? 'Waiting for the relay connection.' : 'You can start now. Late joiners can still play.'}</p>
          ` : `
            <div class="waiting-strip"><span class="pulse-dot"></span>Waiting for the host to start</div>
            <p class="hint center">You can join mid-game. You'll be able to vote in the current round.</p>
          `}
        </section>
      </div>
      <div class="lobby-rules">
        <span><b>60s+</b> to write a backronym (+10s per extra letter)</span>
        <span><b>2 pts</b> for a 1st-place backronym</span>
        <span><b>1 pt</b> for a 2nd-place backronym</span>
        <span><b>+3 / +2 pts</b> when your 1st / 2nd choice wins the round</span>
        <span><b>Unlimited free hints</b> for the lowest score</span>
        <span><b>30 pts</b> reaches the final showdown</span>
      </div>
    </div>`
}

function renderCategoryPick(snap, you) {
  const isChooser = snap.chooserId === myId()
  const offers = you?.categoryOffers || []
  const waitingName = snap.chooserName || 'The host'
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Round ${snap.round} · ${snap.letterCount} letters${snap.suddenDeath ? ' · Sudden death' : ''}</div>
            <h1>${isChooser ? 'Pick a category' : `${waitingName} is picking`}</h1>
            <p class="phase-sub">${isChooser ? 'The host offers three. Choose the theme for this round.' : 'The next category is on its way.'}</p>
          </div>
          ${timerBlock()}
        </div>
        ${isChooser ? `
          <div class="category-grid">
            ${offers.map(cat => `
              <button class="category-card" data-action="pick-category" data-value="${esc(cat)}">
                <span>${esc(cat)}</span><b aria-hidden="true">→</b>
              </button>`).join('')}
          </div>`
        : `
          <div class="panel waiting-card">
            <div class="waiting-dots" aria-hidden="true"><span></span><span></span><span></span></div>
            <h2>${esc(waitingName)} has 20 seconds</h2>
            <p>If they don't choose in time, the host picks instead.</p>
          </div>`}
        ${session.role === 'host' && !isChooser ? `
          <div class="host-controls"><span class="host-note">You're the host. You'll take over if the winner doesn't choose.</span></div>` : ''}
      </main>
    </div>`
}

function renderCategoryReveal(snap) {
  const seconds = Math.max(1, Math.ceil(remainingForView() / 1000))
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <section class="category-reveal-card">
          <div class="eyebrow">Round ${snap.round}${snap.suddenDeath ? ' · Sudden death' : ''} · Category chosen</div>
          <h1 class="category-reveal-name">${esc(snap.category || '')}</h1>
          <p class="category-reveal-sub">Get ready. The letters and submission timer start in:</p>
          <div class="timer reveal-timer" data-timer>
            <div class="timer-head"><span class="timer-num" data-time-num>${seconds}</span><span class="timer-unit">sec</span></div>
            <div class="timer-track"><div class="timer-fill"></div></div>
          </div>
        </section>
      </main>
    </div>`
}

function toggleSubmitHelp() {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'submit') return
  if (snap.final?.active) return
  if (currentYou()?.submission) return
  if (ui.helpOpen) {
    ui.helpOpen = false
    ui.helpWords = []
    lastRenderKey = ''
    render()
    return
  }
  const freeHint = !!currentYou()?.freeHints
  if (!freeHint && (ui.helpUsed || currentYou()?.helpUsed)) return
  ui.helpUsed = !freeHint
  ui.helpFree = freeHint
  ui.helpOpen = true
  playCue('ideas')
  const seen = new Set()
  ui.helpWords = []
  for (const raw of snap.letters || []) {
    const letter = String(raw).toUpperCase()
    if (seen.has(letter)) continue
    seen.add(letter)
    const pool = WORD_IDEAS[letter] || []
    ui.helpWords.push({ letter, words: shuffle(pool).slice(0, 3) })
  }
  // Opening the ideas panel costs one point, unless this player has the lowest score.
  if (session.role === 'host') {
    applyHelpUse(session.selfId)
  } else {
    session.net.sendIntent({ type: 'help' }, snap.hostId)
    lastRenderKey = ''
    render()
  }
}

function renderSubmitHelp() {
  if (!ui.helpOpen || !ui.helpWords.length) return ''
  return `
    <section class="panel help-panel">
      <div class="help-head">
        <div>
          <div class="eyebrow">Word ideas</div>
          <h2>Three funny words per letter</h2>
        </div>
        <button class="btn ghost small" data-action="toggle-submit-help">Close</button>
      </div>
      <div class="help-rows">
        ${ui.helpWords.map(group => `
          <div class="help-row">
            <span class="help-letter">${esc(group.letter)}</span>
            <div class="help-words">
              ${group.words.map(word => `<span class="help-word">${esc(word)}</span>`).join('')}
            </div>
          </div>`).join('')}
      </div>
      <p class="hint">${ui.helpFree ? 'Free for the lowest score this round. Open it as often as you like.' : 'This cost you 1 point. You can open it once per round.'} Use the ideas or invent your own.</p>
    </section>`
}

let reactionLayer = null

function showReaction(emoji, name = '') {
  if (!REACTIONS.some(r => r.emoji === emoji) || !document.body) return
  if (!reactionLayer || !reactionLayer.isConnected) {
    reactionLayer = document.createElement('div')
    reactionLayer.id = 'reaction-layer'
    reactionLayer.className = 'reaction-layer'
    reactionLayer.setAttribute('aria-hidden', 'true')
    document.body.appendChild(reactionLayer)
  }
  const bubble = document.createElement('div')
  bubble.className = 'reaction-pop'
  bubble.style.setProperty('--x', (8 + Math.random() * 78).toFixed(1) + '%')
  const emojiEl = document.createElement('span')
  emojiEl.className = 'reaction-emoji'
  emojiEl.textContent = emoji
  bubble.appendChild(emojiEl)
  if (name) {
    const nameEl = document.createElement('span')
    nameEl.className = 'reaction-name'
    nameEl.textContent = String(name).slice(0, 24)
    bubble.appendChild(nameEl)
  }
  reactionLayer.appendChild(bubble)
  setTimeout(() => bubble.remove(), 2100)
}

function canReactNow(snap, you) {
  if (!snap || !you) return false
  if (snap.phase === 'vote') {
    if (snap.final?.active) return !!you.ballot || !!you.isFinalist
    return !!you.ballot
  }
  if (snap.phase !== 'submit') return false
  if (snap.final?.active) {
    if (snap.final.intro) return false
    if (!you.isFinalist) return true
    return !you.finalChallenge
  }
  return !!you.submission?.locked
}

function reactionBarHtml(title = 'Send a reaction') {
  return `
    <div class="reaction-bar">
      <div class="eyebrow">${esc(title)}</div>
      <div class="reaction-buttons">
        ${REACTIONS.map(r => `<button class="reaction-btn" type="button" data-action="react" data-value="${r.emoji}" aria-label="React with ${r.label}" title="${r.label}">${r.emoji}</button>`).join('')}
      </div>
      <p class="hint center">Reactions pop up live for everyone.</p>
    </div>`
}

function sendReaction(emoji) {
  const snap = currentSnap()
  const you = currentYou()
  if (!session || !snap || !canReactNow(snap, you)) return
  if (!REACTIONS.some(r => r.emoji === emoji)) return
  const now = Date.now()
  if (session.lastReactionAt && now - session.lastReactionAt < MIN_REACTION_GAP) return
  session.lastReactionAt = now
  const name = session.name || 'Player'
  if (session.role === 'host') {
    showReaction(emoji, name)
    session.net.sendEvent({ kind: 'reaction', emoji, name })
  } else {
    session.net.sendIntent({ type: 'react', emoji }, snap.hostId)
  }
}

function renderFinalSubmitWaiting(snap) {
  const f = snap.final
  const names = f.finalists.map(p => p.name).join(' vs ')
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Final · 90 seconds · Both backronyms</div>
            <h1>The finalists are writing</h1>
            <p class="phase-sub">${esc(names)} are building two backronyms back to back. Voting opens on both once they finish or time runs out.</p>
          </div>
          ${timerBlock()}
        </div>
        <div class="final-challenge-preview">
          ${(f.challenges || []).map(c => `
            <section class="panel final-challenge-card">
              <div class="eyebrow">Challenge ${c.index} · ${c.letters.length} letters</div>
              <h2>${esc(c.category)}</h2>
              <span class="letter-badge">${esc(c.letters.join(' '))}</span>
            </section>`).join('')}
        </div>
        <div class="panel waiting-card">
          <div class="waiting-dots" aria-hidden="true"><span></span><span></span><span></span></div>
          <h2>${esc(names)} are writing</h2>
          <p>You're not a finalist in this final. The remaining players will vote on both challenges once submissions close.</p>
        </div>
        ${reactionBarHtml('Cheer them on')}
        <div class="phase-foot">
          <span class="stat">${f.entriesLocked} of ${f.entriesTotal} backronyms locked in</span>
        </div>
      </main>
    </div>`
}

function renderFinalLockedWaiting(snap, you) {
  const f = snap.final
  const submissions = you?.finalSubmissions || []
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Final · Both backronyms locked in</div>
            <h1>You're all set</h1>
            <p class="phase-sub">Your two final backronyms are locked. Waiting for the other finalist or for voting to open.</p>
          </div>
          ${timerBlock()}
        </div>
        <div class="final-challenge-preview">
          ${(f.challenges || []).map(c => {
            const own = submissions.find(s => s.challenge === c.index)
            return `
              <section class="panel final-challenge-card is-locked">
                <div class="eyebrow">Challenge ${c.index} · ${esc(c.category)}</div>
                <span class="letter-badge">${esc(c.letters.join(' '))}</span>
                ${own ? `
                  <p class="entry-text">${renderEntryText(own.text)}</p>
                  <p class="submit-time">Submitted in <b>${esc(formatSubmitTime(own.elapsedMs))}</b></p>` : `
                  <p class="hint">No backronym locked for this challenge.</p>`}
              </section>`
          }).join('')}
        </div>
        ${reactionBarHtml('Send a reaction while you wait')}
        <div class="phase-foot">
          <span class="stat">${f.entriesLocked} of ${f.entriesTotal} backronyms locked in</span>
        </div>
      </main>
    </div>`
}

function renderFinalIntro(snap) {
  const f = snap.final
  const finalists = (f.finalists || []).map(p => {
    const standing = (snap.standings || []).find(s => s.id === p.id)
    return { ...p, score: standing?.score ?? 0, isHost: (snap.players || []).some(pl => pl.id === p.id && pl.isHost) }
  })
  const hostPlayer = (snap.players || []).find(p => p.isHost)
  const isHostView = session.role === 'host'
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <section class="final-intro-card">
          <div class="eyebrow">Final showdown</div>
          <h1>Final showdown</h1>
          <p class="phase-sub">Top two scorers go head to head. Each finalist must submit 2 backronyms back to back in 90 seconds.</p>
          <div class="finalists-stage">
            ${finalists.map((p, i) => `
              <article class="finalist-card ${i === 0 ? 'first' : 'second'}">
                <div class="finalist-tag">Finalist ${i + 1}${p.id === myId() ? ' · You' : ''}</div>
                <div class="finalist-avatar" aria-hidden="true">${esc((p.name || '?').trim().charAt(0).toUpperCase() || '?')}</div>
                <div class="finalist-name">${esc(p.name || 'Player')}</div>
                <div class="finalist-score">${p.score} pts${p.isHost ? ' · Host' : ''}</div>
              </article>`).join('<div class="vs-badge" aria-hidden="true">VS</div>')}
          </div>
          <div class="final-intro-rules">
            <span><b>2</b> backronyms each</span>
            <span><b>90s</b> total</span>
            <span><b>Vote</b> on both</span>
          </div>
          ${isHostView
            ? '<button class="btn primary big" data-action="begin-final-showdown">Start the final showdown</button>'
            : `<div class="waiting-strip"><span class="pulse-dot"></span>Waiting for ${esc(hostPlayer?.name || 'the host')} to start</div>`}
        </section>
      </main>
    </div>`
}

function renderSubmit(snap, you) {
  const isFinal = !!snap.final?.active
  if (isFinal && snap.final?.intro) return renderFinalIntro(snap)
  if (isFinal && !you?.isFinalist) return renderFinalSubmitWaiting(snap)
  if (isFinal && !you?.finalChallenge) return renderFinalLockedWaiting(snap, you)
  const finalChallenge = isFinal ? you.finalChallenge : null
  const own = you?.submission
  const helpUsed = ui.helpUsed || !!you?.helpUsed
  const editing = !!own && !own.locked && ui.editingSubmission
  const showForm = !own || editing
  const status = draftStatus(ui.draft, snap.letters || ['A', 'B', 'C'])
  const finalEntries = you?.finalSubmissions || []
  const firstFinalEntry = isFinal && finalChallenge === 2
    ? finalEntries.find(s => s.challenge === 1 && s.locked)
    : null
  const finalFirstLocked = finalEntries.some(s => s.challenge === 1 && s.locked)
  const finalSecondLocked = finalEntries.some(s => s.challenge === 2 && s.locked)
  const finalStepClass = (challenge, locked) => locked ? 'done' : finalChallenge === challenge ? 'current' : ''
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">${isFinal
              ? `Final · Backronym ${finalChallenge} of 2`
              : `Round ${snap.round}${snap.suddenDeath ? ' · Sudden death' : ''}`}</div>
            <h1 class="category-title">${esc(snap.category)}</h1>
            <p class="phase-sub">${isFinal
              ? (finalChallenge === 1
                ? 'Head-to-head final. Build your first backronym; locking in moves straight to backronym 2.'
                : 'Backronym 1 is locked. Now build backronym 2 before the 90-second final timer runs out.')
              : snap.category === 'Anything'
                ? 'Anything goes — write whatever you like, using these letters.'
                : 'Build a backronym with these letters.'}</p>
          </div>
          ${timerBlock()}
        </div>
        ${isFinal ? `
        <section class="final-battle-banner" aria-label="Final showdown instructions">
          <div>
            <div class="eyebrow">Final showdown · 2 backronyms back to back</div>
            <strong>You must submit and lock in 2 backronyms.</strong>
            <p>Lock in backronym 1 to move straight to backronym 2. Both must be locked before voting starts.</p>
          </div>
          <div class="final-battle-steps" aria-label="Your final progress">
            <span class="${finalStepClass(1, finalFirstLocked)}">${finalFirstLocked ? '✓' : '1'} <em>Backronym 1</em></span>
            <span class="${finalStepClass(2, finalSecondLocked)}">${finalSecondLocked ? '✓' : '2'} <em>Backronym 2</em></span>
          </div>
        </section>` : ''}
        <div class="letter-row" aria-label="Letters ${esc((snap.letters || []).join(' '))}">
          ${(snap.letters || []).map(letter => `<span class="letter-tile">${esc(letter)}</span>`).join('')}
        </div>
        ${firstFinalEntry ? `
          <div class="locked-strip final-prev-lock"><span class="check-badge small">✓</span> Backronym 1 locked · ${esc(firstFinalEntry.text)}</div>` : ''}
        ${own && !editing ? `
          <section class="panel locked-card ${own.locked ? 'is-locked' : 'is-open'}">
            <div class="check-badge">✓</div>
            <div class="locked-copy">
              <div class="eyebrow">${own.locked ? 'Locked in' : 'Submitted'}</div>
              <p class="entry-text large">${renderEntryText(own.text)}</p>
              <p class="submit-time">Submitted in <b>${esc(formatSubmitTime(own.elapsedMs))}</b></p>
              <p class="hint">${own.locked
                ? (isFinal ? 'Your entry is final. Moving to the next backronym.' : 'Your entry is final. The round ends early once everyone has locked in.')
                : 'You can still change it before locking. Editing updates your submission time.'}</p>
            </div>
          </section>
          ${own.locked ? '' : `
          <div class="submitted-actions">
            <button class="btn ghost" data-action="edit-submission">Edit submission</button>
            <button class="btn primary big" data-action="lock-submission">${isFinal ? (finalChallenge === 1 ? 'Lock in & go to backronym 2' : 'Lock in backronym 2') : 'Lock it in'}</button>
          </div>`}` : ''}
        ${showForm ? `
          ${!own && !isFinal ? `
          <div class="submit-help-bar">
            <button class="btn ghost small" data-action="toggle-submit-help" aria-expanded="${ui.helpOpen}" ${!ui.helpOpen && helpUsed ? 'disabled' : ''}>${ui.helpOpen ? 'Hide word ideas' : helpUsed ? 'Ideas used' : you?.freeHints ? 'Need ideas? (Free)' : 'Need ideas? (−1 pt)'}</button>
          </div>
          ${renderSubmitHelp()}` : ''}
          ${own ? `
          <div class="submitted-actions editing-note"><span class="stat">Editing your submission — updating changes your submission time</span></div>` : ''}
          <form class="entry-form" data-form="submit-entry" autocomplete="off">
            <label class="sr-only" for="entry-input">Your backronym</label>
            <input id="entry-input" name="entry" type="text" maxlength="80" autocapitalize="words" spellcheck="false"
              placeholder="${esc((snap.letters || []).map(l => l + '...').join(' '))}" value="${esc(ui.draft)}">
            <div id="draft-check" class="draft-check ${status.ok ? '' : 'bad'}">${esc(status.message)}</div>
            ${own ? `
            <div class="edit-actions">
              <button class="btn ghost" type="button" data-action="cancel-edit-submission">Cancel</button>
              <button class="btn primary big" type="submit">Update submission</button>
            </div>` : `
            <button class="btn primary big" type="submit">Submit backronym</button>`}
          </form>` : ''}
        ${!isFinal && own?.locked ? reactionBarHtml('Send a reaction while you wait') : ''}
        <div class="phase-foot">
          <span class="stat">${isFinal
            ? `${snap.final.entriesLocked} of ${snap.final.entriesTotal} backronyms locked in`
            : `${snap.lockedCount} of ${snap.submitterCount} locked in · ${snap.submittedCount} submitted`}</span>
          ${session.role === 'host' && !isFinal ? `
            <button class="btn ghost small" data-action="host-close-submit">Close submissions early</button>` : ''}
        </div>
      </main>
    </div>`
}

function renderFinalVoteWaiting(snap, you) {
  const f = snap.final
  const names = f.finalists.map(p => p.name).join(' vs ')
  const challenges = f.voteChallenges || []
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Final · Both challenges · Vote</div>
            <h1>The others are voting</h1>
            <p class="phase-sub">${esc(names)} are the finalists. The remaining players are choosing a winner for each challenge.</p>
          </div>
          ${timerBlock()}
        </div>
        <div class="locked-strip"><span class="check-badge small">✓</span> ${snap.votesIn} of ${snap.voterCount} votes in</div>
        ${displayFinalVoteChallenges(challenges)}
        ${reactionBarHtml('Send a reaction while you wait')}
        <div class="phase-foot">
          <span class="stat">${snap.votesIn} of ${snap.voterCount} voted</span>
        </div>
      </main>
    </div>`
}

function displayFinalVoteChallenges(challenges) {
  return `<div class="final-vote-list">${challenges.map(c => `
    <section class="final-vote-block">
      <div class="final-vote-head">
        <div>
          <div class="eyebrow">Challenge ${c.index} · ${esc(c.category)}</div>
          <div class="letter-badge">${esc(c.letters.join(' '))}</div>
        </div>
      </div>
      ${c.cancelledCount ? `<div class="cancel-notice">${c.cancelledCount} identical entries cancelled each other out and cannot receive votes.</div>` : ''}
      ${c.entries.length === 0 ? `
        <div class="entry-card"><p class="entry-text">No valid entries for this challenge.</p></div>` :
        c.entries.length === 1 ? `
        <article class="entry-card">
          <div class="entry-top"><span class="entry-index">Only entry</span><span class="tag gold">Automatic win · all votes</span></div>
          <p class="entry-text">${renderEntryText(c.entries[0].text)}</p>
        </article>` : `
        <div class="entry-list">
          ${c.entries.map((entry, index) => `
            <article class="entry-card">
              <div class="entry-top"><span class="entry-index">Entry ${index + 1}</span></div>
              <p class="entry-text">${renderEntryText(entry.text)}</p>
            </article>`).join('')}
        </div>`}
    </section>`).join('')}</div>`
}

function renderFinalVote(snap, you) {
  const f = snap.final
  const challenges = f.voteChallenges || []
  const ballot = you?.ballot || null
  const picks = ballot?.picks || ui.finalPicks || {}
  const required = challenges.filter(c => c.entries.length >= 2)
  const complete = required.length > 0 && required.every(c =>
    picks[c.index] && c.entries.some(e => e.id === picks[c.index])
  )
  const missing = required.filter(c => !picks[c.index] || !c.entries.some(e => e.id === picks[c.index]))
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Final · Both challenges · Anonymous vote</div>
            <h1>${ballot ? 'Votes locked in' : 'Pick a winner for each challenge'}</h1>
            <p class="phase-sub">${ballot
              ? 'Waiting for the other players to finish.'
              : 'Choose one backronym to win each challenge. Only the remaining players can vote.'}</p>
          </div>
          ${timerBlock()}
        </div>
        ${ballot ? `
          <div class="locked-strip"><span class="check-badge small">✓</span> Ballot submitted · ${snap.votesIn} vote${snap.votesIn === 1 ? '' : 's'} in</div>` : ''}
        <div class="final-vote-list">
          ${challenges.map(c => `
            <section class="final-vote-block">
              <div class="final-vote-head">
                <div>
                  <div class="eyebrow">Challenge ${c.index} · ${esc(c.category)}</div>
                  <div class="letter-badge">${esc(c.letters.join(' '))}</div>
                </div>
                ${c.entries.length >= 2 ? `<span class="chip soft">${picks[c.index] ? 'Picked' : 'Pick one'}</span>` : ''}
              </div>
              ${c.cancelledCount ? `<div class="cancel-notice">${c.cancelledCount} identical entries cancelled each other out and cannot receive votes.</div>` : ''}
              ${c.entries.length === 0 ? `
                <div class="entry-card"><p class="entry-text">No valid entries for this challenge.</p></div>` :
                c.entries.length === 1 ? `
                <article class="entry-card">
                  <div class="entry-top"><span class="entry-index">Only entry</span><span class="tag gold">Automatic win · all votes</span></div>
                  <p class="entry-text">${renderEntryText(c.entries[0].text)}</p>
                </article>` : `
                <div class="entry-list">
                  ${c.entries.map((entry, index) => {
                    const picked = picks[c.index] === entry.id
                    return `
                      <article class="entry-card vote-card ${picked ? 'picked-first' : ''}">
                        <div class="entry-top">
                          <span class="entry-index">Option ${index + 1}</span>
                        </div>
                        <p class="entry-text">${renderEntryText(entry.text)}</p>
                        <div class="vote-actions">
                          <button class="vote-btn first ${picked ? 'active' : ''}" data-action="pick-final-vote" data-value="${esc(entry.id)}" data-slot="${c.index}"
                            ${ballot ? 'disabled' : ''} aria-pressed="${picked}">
                            <span>${picked ? '✓ Picked' : 'Pick winner'}</span>
                          </button>
                        </div>
                      </article>`
                  }).join('')}
                </div>`}
            </section>`).join('')}
        </div>
        ${!ballot ? `
          <div class="vote-submit">
            <p class="hint center">${missing.length === 0
              ? 'Ready. Your picks are locked once you submit.'
              : missing.length === required.length
                ? 'Pick a winner for each challenge.'
                : `Still choose a winner for Challenge ${missing[0].index}.`}</p>
            <button class="btn primary big" data-action="cast-vote" ${complete ? '' : 'disabled'}>Lock in my votes</button>
          </div>` : ''}
        ${ballot ? reactionBarHtml('Send a reaction while you wait') : ''}
        <div class="phase-foot">
          <span class="stat">${snap.votesIn} of ${snap.voterCount} voted</span>
        </div>
      </main>
    </div>`
}

function renderVote(snap, you) {
  const isFinal = !!snap.final?.active
  if (isFinal) return you?.canFinalVote ? renderFinalVote(snap, you) : renderFinalVoteWaiting(snap, you)
  const entries = snap.entries || []
  const firstOnly = entries.length <= 2
  const own = you?.ownEntryId || null
  const ballot = you?.ballot || null
  const first = ballot?.first || ui.voteFirst
  const second = firstOnly ? null : (ballot?.second || ui.voteSecond)
  const complete = firstOnly ? !!first : !!(first && second && first !== second)
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Round ${snap.round} · Anonymous vote</div>
            <h1>${ballot ? 'Votes locked in' : firstOnly ? 'Pick your 1st place backronym' : 'Pick your 1st and 2nd place backronyms'}</h1>
            <div class="round-category"><span>Category</span><strong>${esc(snap.category || '')}</strong></div>
            <p class="phase-sub">${ballot
              ? 'Waiting for the other players to finish.'
              : firstOnly
                ? 'Two entries this round, so pick a 1st place backronym only. You cannot vote for your own entry.'
                : 'Pick a 1st place backronym and a 2nd place backronym. You cannot vote for your own entry.'}</p>
          </div>
          ${timerBlock()}
        </div>
        ${ballot ? `
          <div class="locked-strip"><span class="check-badge small">✓</span> Ballot submitted · ${snap.votesIn} vote${snap.votesIn === 1 ? '' : 's'} in</div>` : ''}
        ${snap.cancelledCount ? `<div class="cancel-notice">${snap.cancelledCount} identical entries cancelled each other out and cannot receive votes.</div>` : ''}
        <div class="entry-list">
          ${entries.map((entry, index) => {
            const isOwn = entry.id === own
            const isFirst = entry.id === first
            const isSecond = entry.id === second
            return `
              <article class="entry-card vote-card ${isOwn ? 'own' : ''} ${isFirst ? 'picked-first' : ''} ${isSecond ? 'picked-second' : ''}">
                <div class="entry-top">
                  <span class="entry-index">Entry ${index + 1}</span>
                  ${isOwn ? '<span class="tag">Your entry</span>' : ''}
                </div>
                <p class="entry-text">${renderEntryText(entry.text)}</p>
                <div class="vote-actions">
                  <button class="vote-btn first ${isFirst ? 'active' : ''}" data-action="pick-vote" data-value="${esc(entry.id)}" data-slot="first"
                    ${isOwn || ballot ? 'disabled' : ''} aria-pressed="${isFirst}">
                    <span>1st place</span><small>+2</small>
                  </button>
                  ${firstOnly ? '' : `
                  <button class="vote-btn second ${isSecond ? 'active' : ''}" data-action="pick-vote" data-value="${esc(entry.id)}" data-slot="second"
                    ${isOwn || ballot ? 'disabled' : ''} aria-pressed="${isSecond}">
                    <span>2nd place</span><small>+1</small>
                  </button>`}
                </div>
              </article>`
          }).join('')}
        </div>
        ${!ballot ? `
          <div class="vote-submit">
            <p class="hint center">${firstOnly
              ? (!first ? 'Pick your 1st place backronym.' : 'Ready. Your vote is locked once you submit.')
              : (!first ? 'Pick your 1st place backronym.' : !second ? 'Now pick a different 2nd place backronym.' : 'Ready. Your 1st and 2nd place votes are locked once you submit.')}</p>
            <button class="btn primary big" data-action="cast-vote" ${complete ? '' : 'disabled'}>${firstOnly ? 'Lock in my vote' : 'Lock in my votes'}</button>
          </div>` : ''}
        ${ballot ? reactionBarHtml('Send a reaction while you wait') : ''}
        <div class="phase-foot">
          <span class="stat">${snap.votesIn} of ${snap.voterCount} voted</span>
          ${session.role === 'host' && !isFinal ? `
            <button class="btn ghost small" data-action="host-close-vote">Close voting early</button>` : ''}
        </div>
      </main>
    </div>`
}

function finalTallyHtml(final, highlightId = null) {
  const names = final.finalists
  const sorted = names.slice().sort((a, b) =>
    (final.voteTotals[b.id] || 0) - (final.voteTotals[a.id] || 0) ||
    (final.legWins[b.id] || 0) - (final.legWins[a.id] || 0)
  )
  return `
    <div class="final-tally">
      ${sorted.map(p => {
        const votes = final.voteTotals[p.id] || 0
        const wins = final.legWins[p.id] || 0
        const isWinner = highlightId ? p.id === highlightId : false
        return `
          <div class="final-tally-row ${isWinner ? 'is-winner' : ''}">
            <span class="final-tally-name">${isWinner ? '<span class="crown-small" aria-hidden="true">★</span>' : ''}${esc(p.name)}</span>
            <span class="final-tally-stat"><b>${votes}</b> vote${votes === 1 ? '' : 's'}</span>
            <span class="final-tally-legs">${wins} challenge win${wins === 1 ? '' : 's'}</span>
          </div>`
      }).join('')}
    </div>`
}

function renderResults(snap) {
  const rr = snap.roundResult
  if (!rr) return ''
  if (rr.skipped) {
    return `
      <div class="screen game-screen">
        ${topbarHtml(snap)}
        <main class="phase">
          <div class="panel message-card result-skip">
            <div class="big-icon">🤷</div>
            <div class="eyebrow">Round ${snap.round} · ${esc(snap.category || '')}</div>
            <h2>No vote this round</h2>
            <p>${esc(rr.reason || 'Not enough entries.')} No points were awarded.</p>
            ${rr.cancelledCount ? `<p class="cancel-notice">${rr.cancelledCount} identical entries cancelled each other out and could not receive votes.</p>` : ''}
            ${session.role === 'host'
              ? '<button class="btn primary big" data-action="host-continue">Continue</button>'
              : '<div class="waiting-strip"><span class="pulse-dot"></span>Waiting for the host to continue</div>'}
          </div>
          <section class="panel standings-panel">
            <div class="eyebrow">Standings</div>
            ${standingsHtml(snap, true)}
          </section>
        </main>
      </div>`
  }
  const winner = rr.entries.find(e => e.winner)
  const autoWin = !!winner && rr.ballots === 0 && rr.entries.length === 1
  const firstOnly = rr.entries.length <= 2
  return `
    <div class="screen game-screen">
      ${topbarHtml(snap)}
      <main class="phase">
        <div class="phase-head">
          <div>
            <div class="eyebrow">Round ${snap.round} results</div>
            <h1>${autoWin ? 'Automatic round win' : winner ? 'Best backronym' : 'No votes cast'}</h1>
            ${winner ? `<p class="round-winner-name">by <strong>${esc(rr.winnerName || 'Player')}</strong></p>` : ''}
            <div class="round-category"><span>Category</span><strong>${esc(snap.category || '')}</strong></div>
            <p class="phase-sub">${autoWin
              ? 'Only one valid backronym remained, so it wins the round.'
              : snap.suddenDeath ? 'Sudden death is on. Highest round score takes the game.' : 'Points are in and the table has moved.'}</p>
          </div>
          <span class="letter-badge">${esc((snap.letters || []).join(' '))}</span>
        </div>
        ${rr.cancelledCount ? `<div class="cancel-notice">${rr.cancelledCount} identical entries cancelled each other out and could not receive votes.</div>` : ''}
        ${winner ? `
          <section class="winner-banner">
            <div class="crown" aria-hidden="true">★</div>
            <div class="eyebrow">Round winner</div>
            <div class="winner-name-banner">${esc(rr.winnerName || 'Player')}</div>
            <p class="entry-text xlarge">${renderEntryText(winner.text)}</p>
            <div class="winner-bonus">+${rr.winnerBonus} round bonus</div>
            ${(rr.winnerFirstVoterCount || rr.winnerSecondVoterCount) ? `<div class="winner-vote-bonus">${[
              rr.winnerFirstVoterCount ? `+${WINNER_FIRST_BONUS} pts to ${rr.winnerFirstVoterCount} first-choice voter${rr.winnerFirstVoterCount === 1 ? '' : 's'}` : '',
              rr.winnerSecondVoterCount ? `+${WINNER_SECOND_BONUS} pts to ${rr.winnerSecondVoterCount} second-choice voter${rr.winnerSecondVoterCount === 1 ? '' : 's'}` : ''
            ].filter(Boolean).join(' · ')} who picked the winner</div>` : ''}
          </section>` : ''}
        <div class="entry-list result-list">
          ${rr.entries.map((entry, index) => `
            <article class="entry-card result-card ${entry.winner ? 'is-winner' : ''}">
              <div class="entry-top">
                <span class="entry-index">Entry ${index + 1}</span>
                ${entry.winner ? '<span class="tag gold">Round winner</span>' : ''}
              </div>
              <p class="entry-text">${renderEntryText(entry.text)}</p>
              <div class="score-chips">
                ${autoWin ? '' : `<span>1st place × ${entry.first}</span>${firstOnly ? '' : `<span>2nd place × ${entry.second}</span>`}`}
                ${entry.speedBonus ? '<span class="chip-speed">Fastest +3</span>' : ''}
                ${entry.winnerBonus ? `<span class="chip-winner">Winner +${entry.winnerBonus}</span>` : ''}
              </div>
              <div class="result-total"><b>${entry.total}</b> pts</div>
            </article>`).join('')}
        </div>
        <section class="panel standings-panel">
          <div class="panel-head"><div><div class="eyebrow">Race to ${snap.targetScore}</div><h2>Standings</h2></div></div>
          ${standingsHtml(snap, true)}
        </section>
        <div class="host-controls">
          ${session.role === 'host'
            ? '<button class="btn primary big" data-action="host-continue">Continue</button>'
            : '<div class="waiting-strip"><span class="pulse-dot"></span>Waiting for the host to continue</div>'}
        </div>
      </main>
    </div>`
}

function renderGameOver(snap) {
  const winner = snap.winner
  const f = snap.final?.active && snap.final.winnerId ? snap.final : null
  const finalVotes = f && winner ? (f.voteTotals[winner.id] || 0) : 0
  const confetti = Array.from({ length: 22 }, (_, i) => {
    const hue = (i * 47) % 360
    return `<i style="--x:${(i * 37) % 100}%;--d:${(i % 7) * 0.28}s;--s:${(i % 5) * 0.16 + 0.5}s;--c:hsl(${hue} 90% 62%)"></i>`
  }).join('')
  return `
    <div class="screen gameover-screen">
      <div class="confetti" aria-hidden="true">${confetti}</div>
      ${topbarHtml(snap)}
      <main class="phase gameover-phase">
        <section class="gameover-hero">
          <div class="trophy" aria-hidden="true">🏆</div>
          <div class="eyebrow">${f ? 'Final showdown champion' : snap.suddenDeath ? 'Sudden death winner' : `First to ${snap.targetScore}`}</div>
          <h1>${esc(winner?.name || 'We have a winner')} wins!</h1>
          <p class="lede">${f
            ? `${esc(winner?.name || 'The champion')} won the final showdown with ${finalVotes} vote${finalVotes === 1 ? '' : 's'} across two head-to-head challenges.`
            : winner ? `${winner.score} points. Quick wit, questionable phrases, a worthy champion.` : 'Game over.'}</p>
        </section>
        ${f ? `
        <section class="panel standings-panel final-showdown-panel">
          <div class="panel-head"><div><div class="eyebrow">Final showdown</div><h2>${esc(f.finalists.map(p => p.name).join(' vs '))}</h2></div></div>
          ${finalTallyHtml(f, winner?.id)}
          <div class="final-legs">
            ${f.results.map(leg => `
              <div class="final-leg-card">
                <div class="eyebrow">Challenge ${leg.leg} · ${esc(leg.category)}</div>
                ${leg.cancelledCount ? `<p class="cancel-notice small">${leg.cancelledCount} identical entries were cancelled.</p>` : ''}
                ${leg.entries.map(entry => `
                  <div class="final-leg-entry ${entry.winner ? 'is-winner' : ''}">
                    <span class="final-leg-name">${esc(finalistName(f, entry.playerId))}${entry.winner ? ' ★' : ''}</span>
                    <span class="final-leg-text">${renderEntryText(entry.text)}</span>
                    <span class="final-leg-votes">${entry.votes} vote${entry.votes === 1 ? '' : 's'}</span>
                  </div>`).join('')}
              </div>`).join('')}
          </div>
        </section>` : ''}
        <section class="panel standings-panel final-panel">
          <div class="panel-head"><div><div class="eyebrow">Final scores</div><h2>Standings</h2></div></div>
          ${standingsHtml(snap)}
          ${session.role === 'host' ? `
            <button class="btn primary big" data-action="play-again">Play again in this room</button>
            <p class="hint center">Everyone stays in the lobby and scores reset to zero.</p>` : `
            <div class="waiting-strip"><span class="pulse-dot"></span>Waiting for the host to start a rematch</div>`}
        </section>
      </main>
    </div>`
}

/* ------------------------------------------------------------------ */
/* main render                                                         */
/* ------------------------------------------------------------------ */

function render() {
  if (!session) { renderHome(); return }
  configureMusicForRole(session.role === 'host')
  if (session.role === 'player') {
    if (session.full) { stopMusic(); audioPhaseKey = ''; renderFull(); return }
    if (session.hostGone) { stopMusic(); audioPhaseKey = ''; renderHostGone(); return }
    const snap = session.snap
    if (!snap) { renderConnecting(); return }
  }
  const snap = currentSnap()
  if (!snap) { renderConnecting(); return }

  const phaseKey = `${snap.round}:${snap.phase}:${snap.final?.active ? 'final' : 'round'}`
  const musicTrack = snap.phase === 'vote' ? 'vote_music' : (snap.final?.active ? 'final_music' : 'music')
  if (snap.phase === 'lobby') stopMusic()
  else startMusic(musicTrack)
  if (phaseKey !== audioPhaseKey) {
    const prevAudioKey = audioPhaseKey
    audioPhaseKey = phaseKey
    if (prevAudioKey) {
      if (snap.phase === 'vote') {
        playCue('reveal')
      } else if (snap.phase === 'gameover') {
        playCue('game_win')
        duckMusic(4200)
      }
    }
  }
  if (snap.phase === 'results' && !snap.final?.active) {
    const winKey = `${snap.round}:results`
    const hasWinner = snap.roundResult && !snap.roundResult.skipped && snap.roundResult.winnerEntryId
    if (hasWinner && lastRoundCueKey !== winKey) {
      lastRoundCueKey = winKey
      playCue('round_win')
    }
  }
  const enteringGameOver = phaseKey !== lastPhaseKey && snap.phase === 'gameover'
  if (phaseKey !== lastPhaseKey) {
    lastPhaseKey = phaseKey
    ui.voteFirst = null
    ui.voteSecond = null
    ui.finalPicks = {}
    ui.editingSubmission = false
    ui.draft = ''
    ui.helpOpen = false
    ui.helpWords = []
    ui.helpUsed = false
    ui.helpFree = false
  }

  const you = currentYou()
  const viewerFinalChallenge = you?.finalChallenge || null
  if (viewerFinalChallenge !== lastFinalChallenge) {
    lastFinalChallenge = viewerFinalChallenge
    if (snap.phase === 'submit' && snap.final?.active) {
      ui.draft = ''
      ui.editingSubmission = false
      ui.helpOpen = false
      ui.helpWords = []
      ui.helpFree = false
    }
  }
  const key = [
    session.role,
    snap.version,
    snap.phase,
    snap.round,
    snap.final?.active ? 'final' : '',
    snap.final?.intro ? 'intro' : '',
    snap.final?.entriesLocked ?? '',
    snap.final?.winnerId || '',
    you?.finalChallenge ?? '',
    (you?.finalSubmissions || []).map(s => `${s.challenge}:${s.locked ? 1 : 0}`).join(','),
    you?.freeHints ? 'free' : '',
    you?.ownEntryId || '',
    you?.submission?.id || '',
    you?.submission?.elapsedMs ?? '',
    you?.submission?.locked ? 'locked' : 'open',
    ui.editingSubmission ? 'editing' : '',
    you?.ballot?.first || '',
    you?.ballot?.second || '',
    you?.ballot?.picks ? Object.entries(you.ballot.picks).map(([k, v]) => k + '=' + v).join(',') : '',
    (you?.categoryOffers || []).join(','),
    ui.voteFirst || '',
    ui.voteSecond || '',
    ui.finalPicks[1] || '',
    ui.finalPicks[2] || '',
    session.role === 'host' ? (session.connected ? 'live' : 'wait') : '',
    session.role === 'player' ? (session.joinSlow ? 'slow' : 'ok') : ''
  ].join('|')
  if (key === lastRenderKey) return
  lastRenderKey = key

  let html = ''
  if (snap.phase === 'lobby') html = renderLobby(snap)
  else if (snap.phase === 'category_pick') html = renderCategoryPick(snap, you)
  else if (snap.phase === 'category_reveal') html = renderCategoryReveal(snap)
  else if (snap.phase === 'submit') html = renderSubmit(snap, you)
  else if (snap.phase === 'vote') html = renderVote(snap, you)
  else if (snap.phase === 'results') html = renderResults(snap)
  else if (snap.phase === 'gameover') html = renderGameOver(snap)
  else html = renderConnecting()

  const activeInput = document.activeElement && document.activeElement.id === 'entry-input'
    ? document.activeElement
    : null
  const focusState = activeInput
    ? { start: activeInput.selectionStart, end: activeInput.selectionEnd }
    : null
  app.innerHTML = html
  if (enteringGameOver) window.scrollTo(0, 0)
  if (focusState) {
    const input = document.getElementById('entry-input')
    if (input) {
      input.value = ui.draft
      input.focus({ preventScroll: true })
      try {
        if (typeof focusState.start === 'number') input.setSelectionRange(focusState.start, focusState.end)
      } catch (e) {}
    }
  }
  requestAnimationFrame(afterRender)
  updateDynamic()
}

function afterRender() {
  if (!session) { focusHomeInput(); return }
  const snap = session.snap
  if (!snap) return
  if (session.role === 'host' && snap.phase === 'lobby') drawInlineQr()
  if (snap.phase === 'submit') {
    const input = document.getElementById('entry-input')
    if (input && input.value !== ui.draft) input.value = ui.draft
    if (input && ui.editingSubmission && document.activeElement !== input) {
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }
  }
}

function updateDynamic() {
  if (!session) return
  const snap = currentSnap()
  if (!snap) return
  const remaining = remainingForView()
  const timer = document.querySelector('[data-timer]')
  if (!timer) return
  tickCountdown(`${snap.round}:${snap.phase}:${snap.final?.active ? 'final' : 'round'}`, remaining)
  const total = phaseTotal(snap)
  const seconds = Math.max(0, Math.ceil(remaining / 1000))
  const num = timer.querySelector('[data-time-num]')
  if (num && num.textContent !== String(seconds)) num.textContent = String(seconds)
  const fill = timer.querySelector('.timer-fill')
  if (fill) {
    const pct = total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0
    fill.style.width = pct.toFixed(1) + '%'
  }
  timer.classList.toggle('urgent', remaining > 0 && remaining <= 10000)
  timer.classList.toggle('done', remaining <= 0)
}

/* ------------------------------------------------------------------ */
/* player actions                                                      */
/* ------------------------------------------------------------------ */

function pickVote(entryId, slot) {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'vote') return
  if (currentYou()?.ballot) return
  if (currentYou()?.ownEntryId === entryId) return
  if (slot === 'first') {
    if (ui.voteFirst === entryId) ui.voteFirst = null
    else {
      ui.voteFirst = entryId
      if (ui.voteSecond === entryId) ui.voteSecond = null
    }
  } else if (slot === 'second') {
    if ((snap.entries || []).length <= 2) return
    if (ui.voteSecond === entryId) ui.voteSecond = null
    else {
      ui.voteSecond = entryId
      if (ui.voteFirst === entryId) ui.voteFirst = null
    }
  }
  render()
}

function pickFinalVote(entryId, challengeIndex) {
  const snap = currentSnap()
  if (!session || !snap || snap.phase !== 'vote' || !snap.final?.active) return
  if (currentYou()?.ballot) return
  const challenge = (snap.final.voteChallenges || []).find(c => String(c.index) === String(challengeIndex))
  if (!challenge || challenge.entries.length < 2) return
  if (!challenge.entries.some(e => e.id === entryId)) return
  const index = Number(challenge.index)
  ui.finalPicks[index] = ui.finalPicks[index] === entryId ? null : entryId
  render()
}

function handleAction(action, value, extra) {
  if (!action) return
  switch (action) {
    case 'create-room': return createRoom()
    case 'join-room': return joinRoomAsPlayer()
    case 'scan-qr': return openScanner()
    case 'leave': return leaveRoom()
    case 'show-qr': return showQrFull()
    case 'start-game': return hostStartGame()
    case 'pick-category': return pickCategoryAction(value)
    case 'toggle-submit-help': return toggleSubmitHelp()
    case 'edit-submission': return startEditSubmission()
    case 'cancel-edit-submission': return cancelEditSubmission()
    case 'lock-submission': return lockMySubmission()
    case 'host-close-submit':
      if (session?.role === 'host') closeSubmit()
      return
    case 'host-close-vote':
      if (session?.role === 'host') closeVote()
      return
    case 'host-continue':
      if (session?.role === 'host') continueAfterResults()
      return
    case 'begin-final-showdown':
      if (session?.role === 'host') beginFinalShowdown()
      return
    case 'react': return sendReaction(value)
    case 'play-again':
      if (session?.role === 'host') playAgain()
      return
    case 'pick-vote': return pickVote(value, extra)
    case 'pick-final-vote': return pickFinalVote(value, extra)
    case 'cast-vote': return submitMyBallot()
  }
}

app.addEventListener('click', e => {
  const target = e.target.closest('[data-action]')
  if (!target || !app.contains(target)) return
  if (target.disabled) return
  handleAction(target.dataset.action, target.dataset.value, target.dataset.slot)
})

app.addEventListener('submit', e => {
  const form = e.target.closest('[data-form="submit-entry"]')
  if (!form) return
  e.preventDefault()
  const input = document.getElementById('entry-input')
  const text = input ? input.value : ''
  submitMyEntry(text)
})

app.addEventListener('input', e => {
  if (e.target && e.target.id === 'entry-input') {
    ui.draft = e.target.value
    const snap = currentSnap()
    const checkEl = document.getElementById('draft-check')
    if (checkEl && snap?.letters) {
      const status = draftStatus(ui.draft, snap.letters)
      checkEl.textContent = status.message
      checkEl.classList.toggle('bad', !status.ok)
    }
  }
})

app.addEventListener('keydown', e => {
  if (e.target?.id === 'name' && e.key === 'Enter') {
    e.preventDefault()
    document.getElementById('code')?.focus()
  } else if (e.target?.id === 'code' && e.key === 'Enter') {
    e.preventDefault()
    handleAction('join-room')
  }
})

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) resumePlayer()
})
window.addEventListener('focus', resumePlayer)

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

initAudio()
renderHome()

setInterval(() => {
  updateDynamic()
}, 250)

try {
  const params = new URLSearchParams(location.search)
  const bootCode = (params.get('room') || '').toUpperCase()
  if (bootCode) {
    const rec = loadPlayerRecord(bootCode)
    if (rec) {
      const nameEl = document.getElementById('name')
      if (nameEl && rec.name) nameEl.value = rec.name
      joinRoomAsPlayer({
        name: rec.name || loadName() || 'Guest',
        code: bootCode,
        id: rec.id,
        broker: params.get('b') != null ? clampBroker(params.get('b')) : 0,
        fixedBroker: params.get('b') != null
      })
    }
  }
} catch (e) {}
