// Pure game rules. No browser access, so the same code runs on the host and in tests.

export const MAX_PLAYERS = 10
export const SUBMIT_MS = 60000
export const EXTRA_LETTER_MS = 10000
export const VOTE_MS = 60000
export const FINAL_SUBMIT_MS = 90000
export const CATEGORY_PICK_MS = 20000
export const CATEGORY_REVEAL_MS = 3000
export const TARGET_SCORE = 30
export const MIN_ENTRIES = 3
export const MAX_ENTRY_LENGTH = 80
export const CATEGORY_OFFERS = 3
export const WINNER_FIRST_BONUS = 3
export const WINNER_SECOND_BONUS = 2

// 2, 3, 4, 5, 4, 3, 2, 3, 4, 5, 4, 3...
export const LETTER_CYCLE = [2, 3, 4, 5, 4, 3]
export const LETTER_POOL = 'ABCDEFGHIJKLMNOPQRSTUVWYZ'
// Q and Z stay in the pool but appear much less often than the other letters.
const RARE_LETTERS = new Set(['Q', 'Z'])
const RARE_LETTER_WEIGHT = 1
const NORMAL_LETTER_WEIGHT = 8
const WEIGHTED_LETTER_POOL = LETTER_POOL.split('').flatMap(letter =>
  Array(RARE_LETTERS.has(letter) ? RARE_LETTER_WEIGHT : NORMAL_LETTER_WEIGHT).fill(letter)
)

export function letterCountForRound(round) {
  const n = Math.max(1, Number(round) || 1)
  return LETTER_CYCLE[(n - 1) % LETTER_CYCLE.length]
}

export function submitMsForLetters(letterCount) {
  const n = Math.max(3, Number(letterCount) || 3)
  return SUBMIT_MS + (n - 3) * EXTRA_LETTER_MS
}

export function shuffle(items, rng = Math.random) {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export function randomLetters(count, rng = Math.random) {
  const out = []
  for (let i = 0; i < count; i++) {
    out.push(WEIGHTED_LETTER_POOL[Math.floor(rng() * WEIGHTED_LETTER_POOL.length)])
  }
  return out
}

export function normalizeEntry(raw) {
  return String(raw ?? '').trim().replace(/\s+/g, ' ')
}

export function validateEntry(raw, letters) {
  const text = normalizeEntry(raw)
  const wanted = Array.isArray(letters) ? letters.map(l => String(l).toUpperCase()) : []
  const n = wanted.length
  if (!text) return { ok: false, error: 'Write a backronym first.' }
  if (text.length > MAX_ENTRY_LENGTH) {
    return { ok: false, error: `Keep it under ${MAX_ENTRY_LENGTH} characters.` }
  }
  const words = text.split(' ')
  if (words.length !== n) {
    return { ok: false, error: `Use exactly ${n} words, one for each letter.` }
  }
  for (let i = 0; i < n; i++) {
    const first = words[i].charAt(0).toUpperCase()
    if (!/[A-Z]/.test(first) || first !== wanted[i]) {
      return { ok: false, error: `Word ${i + 1} must start with ${wanted[i]}.` }
    }
  }
  return { ok: true, text }
}

export function isValidBallot(ballot, entryIds, ownEntryId = null) {
  if (!ballot || typeof ballot !== 'object') return false
  const { first, second } = ballot
  const ids = entryIds instanceof Set ? entryIds : new Set(entryIds || [])
  if (typeof first !== 'string' || !first || !ids.has(first)) return false
  if (ownEntryId && first === ownEntryId) return false
  // With two entries there is only a 1st-place vote. Three or more entries need both choices.
  if (ids.size <= 2) return second === null || second === undefined || second === ''
  if (typeof second !== 'string' || !second || second === first) return false
  if (!ids.has(second)) return false
  if (ownEntryId && second === ownEntryId) return false
  return true
}

/**
 * Score one round.
 * entries: [{ id, playerId, text, seq }]
 * votes: { voterPlayerId: { first: entryId, second: entryId } }
 * fastestEntryId: entry id of the earliest valid submission received by the host
 */
export function scoreRound({ entries, votes, fastestEntryId = null, letterCount = 3 }) {
  const list = Array.isArray(entries) ? entries.slice() : []
  const byId = new Map(list.map(e => [e.id, e]))
  const ownByPlayer = new Map(list.map(e => [e.playerId, e.id]))
  const tally = new Map(list.map(e => [e.id, { first: 0, second: 0 }]))
  const entryIds = new Set(byId.keys())

  let ballots = 0
  const validBallots = []
  for (const [voterId, ballot] of Object.entries(votes || {})) {
    const own = ownByPlayer.get(voterId) || null
    if (!isValidBallot(ballot, entryIds, own)) continue
    tally.get(ballot.first).first += 1
    if (ballot.second) tally.get(ballot.second).second += 1
    validBallots.push({ voterId, ballot })
    ballots += 1
  }

  const scored = list.map((entry, index) => {
    const t = tally.get(entry.id) || { first: 0, second: 0 }
    const votePoints = t.first * 2 + t.second
    const speedBonus = entry.id === fastestEntryId && t.first >= 1 ? 3 : 0
    return {
      id: entry.id,
      playerId: entry.playerId,
      text: entry.text,
      seq: typeof entry.seq === 'number' ? entry.seq : index,
      first: t.first,
      second: t.second,
      votePoints,
      speedBonus,
      winnerBonus: 0,
      total: votePoints + speedBonus,
      winner: false
    }
  })

  let winner = null
  if (scored.length === 1) {
    // A lone submission wins the round automatically; no vote is held.
    winner = scored[0]
  } else if (ballots > 0 && scored.length) {
    winner = scored.slice().sort((a, b) =>
      b.votePoints - a.votePoints ||
      b.first - a.first ||
      a.seq - b.seq
    )[0]
  }

  const winnerBonus = winner ? 2 * letterCount : 0
  if (winner) {
    winner.winnerBonus = winnerBonus
    winner.total += winnerBonus
    winner.winner = true
  }

  const playerPoints = {}
  for (const entry of scored) {
    playerPoints[entry.playerId] = (playerPoints[entry.playerId] || 0) + entry.total
  }

  // Voters who backed the round winner earn a bonus: 3 for a first choice, 2 for a second.
  const voterPoints = {}
  let winnerFirstVoterCount = 0
  let winnerSecondVoterCount = 0
  if (winner) {
    for (const { voterId, ballot } of validBallots) {
      const firstPick = ballot.first === winner.id
      const secondPick = ballot.second === winner.id
      if (!firstPick && !secondPick) continue
      const bonus = firstPick ? WINNER_FIRST_BONUS : WINNER_SECOND_BONUS
      voterPoints[voterId] = bonus
      playerPoints[voterId] = (playerPoints[voterId] || 0) + bonus
      if (firstPick) winnerFirstVoterCount += 1
      else winnerSecondVoterCount += 1
    }
  }

  return {
    entries: scored,
    ballots,
    winnerEntryId: winner ? winner.id : null,
    winnerPlayerId: winner ? winner.playerId : null,
    winnerBonus,
    voterPoints,
    winnerVoterCount: winnerFirstVoterCount + winnerSecondVoterCount,
    winnerFirstVoterCount,
    winnerSecondVoterCount,
    playerPoints
  }
}
