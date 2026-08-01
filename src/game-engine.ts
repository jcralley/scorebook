// Pure scoring engine: event replay, baserunning force resolution, and stat derivation.
// No DOM, no localStorage, no global state, no mutation of inputs. All functions return
// new objects. Imports only from ./types.

import type {
  AtBat,
  BaseState,
  BatterResultCode,
  BattingLine,
  BattingSlot,
  GameEvent,
  GameState,
  HalfInning,
  InningStats,
  RunnerOutcome,
  RunnerOutcomeOption,
  RunnerPromptPlan,
  RunnerPromptQuestion,
  TeamState,
} from './types'

type Base123 = 1 | 2 | 3
type FinalBase = 0 | 1 | 2 | 3 | 4

// ── RESULTS catalog ───────────────────────────────────────────────────────────

export type ResultMeta = {
  l: string // display label
  k: 'hit' | 'out' | 'on' // kind
  base: 0 | 1 | 2 | 3 | 4 // bases earned by the batter's own action
  t: string // full name / tooltip
  dp?: true // marks DP and TP
}

export const RESULTS: Record<BatterResultCode, ResultMeta> = {
  '1B': { l: '1B', k: 'hit', base: 1, t: 'Single' },
  '2B': { l: '2B', k: 'hit', base: 2, t: 'Double' },
  '3B': { l: '3B', k: 'hit', base: 3, t: 'Triple' },
  HR: { l: 'HR', k: 'hit', base: 4, t: 'Home Run' },
  IPHR: { l: 'HR', k: 'hit', base: 4, t: 'Inside-the-park HR' },
  GRD: { l: '2B', k: 'hit', base: 2, t: 'Ground-rule double' },
  BB: { l: 'BB', k: 'on', base: 1, t: 'Walk' },
  IBB: { l: 'IBB', k: 'on', base: 1, t: 'Intentional walk' },
  HBP: { l: 'HBP', k: 'on', base: 1, t: 'Hit by pitch' },
  CI: { l: 'CI', k: 'on', base: 1, t: "Catcher's interference" },
  E: { l: 'E', k: 'on', base: 1, t: 'Reached on error' },
  FC: { l: 'FC', k: 'on', base: 1, t: "Fielder's choice" },
  K3: { l: 'K3', k: 'on', base: 1, t: 'Dropped third strike (reached)' },
  K: { l: 'K', k: 'out', base: 0, t: 'Strikeout (swinging)' },
  Kc: { l: 'ꓘ', k: 'out', base: 0, t: 'Strikeout (looking)' },
  GO: { l: 'GO', k: 'out', base: 0, t: 'Groundout' },
  FO: { l: 'FO', k: 'out', base: 0, t: 'Flyout' },
  LO: { l: 'LO', k: 'out', base: 0, t: 'Lineout' },
  PO: { l: 'PO', k: 'out', base: 0, t: 'Popout' },
  BO: { l: 'BO', k: 'out', base: 0, t: 'Bunt out' },
  SH: { l: 'SAC', k: 'out', base: 0, t: 'Sacrifice bunt' },
  SF: { l: 'SF', k: 'out', base: 0, t: 'Sacrifice fly' },
  IFF: { l: 'IFF', k: 'out', base: 0, t: 'Infield fly' },
  DP: { l: 'DP', k: 'out', base: 0, t: 'Double play', dp: true },
  TP: { l: 'TP', k: 'out', base: 0, t: 'Triple play', dp: true },
}

// ── Stream resolution ─────────────────────────────────────────────────────────

// Remove events that have been voided. A VOID_EVENT with `seq: n` removes the event
// at index n from the effective stream. The VOID_EVENT itself is NOT removed (it is a
// no-op in applyEvent). The input array is never modified.
export function resolveStream(events: readonly GameEvent[]): GameEvent[] {
  const voided = new Set<number>()
  for (const e of events) {
    if (e.type === 'VOID_EVENT') voided.add(e.seq)
  }
  return events.filter((_, i) => !voided.has(i))
}

// ── Half-inning lookup ────────────────────────────────────────────────────────

export function findHalfInning(
  innings: HalfInning[],
  side: 'away' | 'home',
  inning: number,
): HalfInning | undefined {
  return innings.find((h) => h.side === side && h.inning === inning)
}

function replaceOrAddHalfInning(innings: HalfInning[], half: HalfInning): HalfInning[] {
  const idx = innings.findIndex((h) => h.side === half.side && h.inning === half.inning)
  if (idx === -1) return [...innings, half]
  const next = innings.slice()
  next[idx] = half
  return next
}

// ── Half-inning computation (the force algorithm) ─────────────────────────────

// Recomputes all AtBat.derived fields for a half-inning by replaying at-bats in ascending
// batting-slot order. Returns a new HalfInning; inputs are not mutated.
export function computeHalfInning(halfInning: HalfInning, _lineupAtStart: TeamState): HalfInning {
  const slots = Object.keys(halfInning.atBats)
    .map(Number)
    .sort((a, b) => a - b)

  const bases: Record<Base123, AtBat | null> = { 1: null, 2: null, 3: null }
  const resultAtBats: Record<number, AtBat> = {}

  for (const slot of slots) {
    const source = halfInning.atBats[slot]
    if (source === undefined) continue // guard for noUncheckedIndexedAccess

    const R = RESULTS[source.intent.result]
    const hit = source.intent.hitBases ?? R.base
    const adv = source.intent.runnerOutcomes ?? []

    // Fresh AtBat with a mutable derived object we fill in below.
    const thisAb: AtBat = {
      intent: source.intent,
      derived: {
        batterFinalBase: Math.max(hit, source.intent.endBase ?? 0) as FinalBase,
        run: false,
        rbi: source.intent.rbiOverride ?? 0,
        outOnBase: false,
      },
    }

    // Move the runner on `fromBase` per its explicit RunnerOutcome (if any). Updates only
    // the runner's own derived fields and the bases map — never the batter's RBI (RBI is
    // computed separately from the runners who ended up scoring).
    const applyExplicit = (fromBase: Base123): void => {
      const r = bases[fromBase]
      if (r === null) return
      const o = adv.find((x) => x.startBase === fromBase)
      if (o === undefined) return // no instruction; runner holds
      bases[fromBase] = null
      if (o.endBase === 0) {
        r.derived.outOnBase = true
      } else if (o.endBase >= 4) {
        r.derived.run = true
        r.derived.batterFinalBase = 4
      } else {
        bases[o.endBase as Base123] = r
        r.derived.batterFinalBase = Math.max(r.derived.batterFinalBase, o.endBase) as FinalBase
      }
    }

    // ─── CASE 1: Home run (hit >= 4) ───
    if (hit >= 4) {
      let rbi = 0
      for (const b of [3, 2, 1] as const) {
        const r = bases[b]
        if (r !== null) {
          r.derived.run = true
          r.derived.batterFinalBase = 4
          rbi++
          bases[b] = null
        }
      }
      thisAb.derived.batterFinalBase = 4
      thisAb.derived.run = true
      rbi++ // batter's own run
      thisAb.derived.rbi = source.intent.rbiOverride ?? rbi
      resultAtBats[slot] = thisAb
      continue // batter scored; do not place on bases
    }

    // ─── CASE 2: Double / triple play ───
    if (R.dp) {
      for (const b of [3, 2, 1] as const) applyExplicit(b)
      thisAb.derived.batterFinalBase = 0
      thisAb.derived.run = false
      thisAb.derived.rbi = source.intent.rbiOverride ?? 0
      resultAtBats[slot] = thisAb
      continue
    }

    // ─── CASE 3: Batter reaches (hit >= 1) ───
    if (hit >= 1) {
      // Capture the runners on base before this at-bat so we can count who scored for RBI.
      const preRunners: AtBat[] = ([1, 2, 3] as const)
        .map((b) => bases[b])
        .filter((r): r is AtBat => r !== null)

      // Push the runner on base b up one base, making room recursively first so a chain
      // of forced runners resolves from the lead runner down.
      const pushFrom = (b: Base123): void => {
        const r = bases[b]
        if (r === null) return
        const nb = b + 1
        if (nb >= 4) {
          r.derived.run = true
          r.derived.batterFinalBase = 4
          bases[b] = null
        } else {
          pushFrom(nb as Base123)
          bases[nb as Base123] = r
          r.derived.batterFinalBase = Math.max(r.derived.batterFinalBase, nb) as FinalBase
          bases[b] = null
        }
      }

      // Force cascade: for each base the batter passes through (1..hit), push any occupant.
      for (let step = 1; step <= hit; step++) {
        if (bases[step as Base123] !== null) pushFrom(step as Base123)
      }

      // Explicit (unforced) advances, lead runner first.
      for (const b of [3, 2, 1] as const) applyExplicit(b)

      // RBI: runners on base before this at-bat who ended up scoring.
      const scored = preRunners.filter((r) => r.derived.run).length
      thisAb.derived.rbi = source.intent.rbiOverride ?? scored

      // Place the batter on their earned base.
      thisAb.derived.batterFinalBase = Math.max(thisAb.derived.batterFinalBase, hit) as FinalBase
      bases[hit as Base123] = thisAb
      resultAtBats[slot] = thisAb
      continue
    }

    // ─── CASE 4: Non-reaching out (hit === 0, not DP/TP) ───
    const preRunners: AtBat[] = ([1, 2, 3] as const)
      .map((b) => bases[b])
      .filter((r): r is AtBat => r !== null)
    for (const b of [3, 2, 1] as const) applyExplicit(b)
    const scored = preRunners.filter((r) => r.derived.run).length
    thisAb.derived.rbi = source.intent.rbiOverride ?? scored
    thisAb.derived.batterFinalBase = 0
    resultAtBats[slot] = thisAb
  }

  return { ...halfInning, atBats: resultAtBats }
}

// ── Base state immediately before an at-bat ───────────────────────────────────

// Replays the at-bats before `slot` to determine the base state facing that batter.
// Reimplements the base-tracking loop from computeHalfInning (which does not expose the
// intermediate bases map). Does not compute RBI.
export function basesBeforeAtBat(halfInning: HalfInning, slot: number): BaseState {
  const slots = Object.keys(halfInning.atBats)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((s) => s < slot)

  const bases: Record<Base123, AtBat | null> = { 1: null, 2: null, 3: null }
  let outs = 0

  for (const s of slots) {
    const ab = halfInning.atBats[s]
    if (ab === undefined) continue

    const R = RESULTS[ab.intent.result]
    const hit = ab.intent.hitBases ?? R.base
    const adv = ab.intent.runnerOutcomes ?? []

    const applyExplicit = (fromBase: Base123): void => {
      const r = bases[fromBase]
      if (r === null) return
      const o = adv.find((x) => x.startBase === fromBase)
      if (o === undefined) return
      bases[fromBase] = null
      if (o.endBase === 0) {
        // runner out; counted below via runnerOutcomes scan
      } else if (o.endBase >= 4) {
        // runner scores; leaves the bases
      } else {
        bases[o.endBase as Base123] = r
      }
    }

    if (hit >= 4) {
      bases[1] = null
      bases[2] = null
      bases[3] = null
    } else if (R.dp) {
      for (const b of [3, 2, 1] as const) applyExplicit(b)
      outs++ // batter
    } else if (hit >= 1) {
      const pushFrom = (b: Base123): void => {
        const r = bases[b]
        if (r === null) return
        const nb = b + 1
        if (nb >= 4) {
          bases[b] = null
        } else {
          pushFrom(nb as Base123)
          bases[nb as Base123] = r
          bases[b] = null
        }
      }
      for (let step = 1; step <= hit; step++) {
        if (bases[step as Base123] !== null) pushFrom(step as Base123)
      }
      for (const b of [3, 2, 1] as const) applyExplicit(b)
      bases[hit as Base123] = ab
    } else {
      for (const b of [3, 2, 1] as const) applyExplicit(b)
      outs++ // batter
    }

    // Count runner outs from explicit outcomes.
    for (const ro of adv) {
      if (ro.endBase === 0) outs++
    }
  }

  return {
    first: bases[1],
    second: bases[2],
    third: bases[3],
    outs: Math.min(outs, 3),
  }
}

// ── Out counting ──────────────────────────────────────────────────────────────

export function totalOuts(halfInning: HalfInning): number {
  let outs = 0
  for (const ab of Object.values(halfInning.atBats)) {
    if (RESULTS[ab.intent.result].k === 'out') outs++
    for (const ro of ab.intent.runnerOutcomes ?? []) {
      if (ro.endBase === 0) outs++
    }
  }
  return Math.min(outs, 3)
}

// ── Event application ─────────────────────────────────────────────────────────

const EMPTY_SLOT = (): BattingSlot => ({ player: { num: '', name: '' }, defensivePos: null })

export function applyEvent(state: GameState | null, event: GameEvent): GameState {
  switch (event.type) {
    case 'GAME_CREATED': {
      return {
        id: event.id,
        date: event.date,
        rules: event.rules,
        away: {
          name: event.awayName,
          battingOrder: Array.from({ length: 9 }, EMPTY_SLOT),
          pitcher: null,
          dhActive: event.rules.dh,
        },
        home: {
          name: event.homeName,
          battingOrder: Array.from({ length: 9 }, EMPTY_SLOT),
          pitcher: null,
          dhActive: event.rules.dh,
        },
        innings: [],
        currentInning: 1,
        currentHalf: 'top',
      }
    }

    case 'BATTING_SLOT_SET': {
      const s = nonNull(state)
      const team = s[event.side]
      const battingOrder = team.battingOrder.slice()
      battingOrder[event.slot] = event.entry
      return { ...s, [event.side]: { ...team, battingOrder } }
    }

    case 'TEAM_RENAMED': {
      const s = nonNull(state)
      const team = s[event.side]
      return { ...s, [event.side]: { ...team, name: event.name } }
    }

    case 'PITCHER_SET': {
      const s = nonNull(state)
      const team = s[event.side]
      return { ...s, [event.side]: { ...team, pitcher: event.pitcher } }
    }

    case 'DH_VACATED': {
      const s = nonNull(state)
      const team = s[event.side]
      const battingOrder = team.battingOrder.slice()
      const existing = battingOrder[event.slot]
      if (existing !== undefined) {
        battingOrder[event.slot] = { ...existing, defensivePos: event.newDefensivePos }
      }
      return { ...s, [event.side]: { ...team, battingOrder, dhActive: false } }
    }

    case 'AT_BAT_RECORDED': {
      const s = nonNull(state)
      const existing = findHalfInning(s.innings, event.side, event.inning)
      const half: HalfInning = existing ?? {
        side: event.side,
        inning: event.inning,
        lineupAtStart: s[event.side],
        atBats: {},
        betweenPitchEvents: [],
      }
      const stub: AtBat = {
        intent: event.intent,
        derived: { batterFinalBase: 0, run: false, rbi: 0, outOnBase: false },
      }
      const updatedAtBats = { ...half.atBats, [event.playerIndex]: stub }
      const recomputed = computeHalfInning({ ...half, atBats: updatedAtBats }, half.lineupAtStart)
      return { ...s, innings: replaceOrAddHalfInning(s.innings, recomputed) }
    }

    case 'AT_BAT_CLEARED': {
      const s = nonNull(state)
      const existing = findHalfInning(s.innings, event.side, event.inning)
      if (existing === undefined) return s
      const nextAtBats: Record<number, AtBat> = {}
      for (const [k, v] of Object.entries(existing.atBats)) {
        if (Number(k) !== event.playerIndex) nextAtBats[Number(k)] = v
      }
      const recomputed = computeHalfInning(
        { ...existing, atBats: nextAtBats },
        existing.lineupAtStart,
      )
      return { ...s, innings: replaceOrAddHalfInning(s.innings, recomputed) }
    }

    case 'BETWEEN_PITCH_RECORDED': {
      const s = nonNull(state)
      const existing = findHalfInning(s.innings, event.side, event.inning)
      const half: HalfInning = existing ?? {
        side: event.side,
        inning: event.inning,
        lineupAtStart: s[event.side],
        atBats: {},
        betweenPitchEvents: [],
      }
      const nextHalf: HalfInning = {
        ...half,
        betweenPitchEvents: [...half.betweenPitchEvents, event.event],
      }
      return { ...s, innings: replaceOrAddHalfInning(s.innings, nextHalf) }
    }

    case 'INNING_CHANGED': {
      const s = nonNull(state)
      return { ...s, currentInning: event.inning, currentHalf: event.half }
    }

    case 'PITCH_RECORDED': // future feature; no state change yet
    case 'VOID_EVENT': // resolved by resolveStream; no-op here
    case 'NOTE': {
      return nonNull(state)
    }

    default: {
      const _exhaustive: never = event
      return _exhaustive
    }
  }
}

function nonNull(state: GameState | null): GameState {
  if (state === null) {
    throw new Error('GAME_CREATED must be the first event in the stream')
  }
  return state
}

// ── Replay ────────────────────────────────────────────────────────────────────

export function replayEvents(events: readonly GameEvent[]): GameState {
  const effective = resolveStream(events)
  return effective.reduce<GameState | null>((state, event) => applyEvent(state, event), null) as GameState
}

// ── Runner prompt planning ────────────────────────────────────────────────────

const BASE_NAME: Record<1 | 2 | 3 | 4, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: 'home' }

export function planRunnerPrompts(
  halfInning: HalfInning,
  slot: number,
  result: BatterResultCode,
): RunnerPromptPlan {
  const baseState = basesBeforeAtBat(halfInning, slot)
  const R = RESULTS[result]
  const hit = R.base
  const batterReaches = R.k === 'hit' || R.k === 'on'

  const runnerAt = (b: Base123): AtBat | null =>
    b === 1 ? baseState.first : b === 2 ? baseState.second : baseState.third

  // Forced runners: unbroken chain from 1st up, batter reaches at least that base.
  const forced: Record<Base123, boolean> = { 1: false, 2: false, 3: false }
  if (batterReaches && hit >= 1 && baseState.first !== null) {
    forced[1] = true
    if (baseState.second !== null && hit >= 2) {
      forced[2] = true
      if (baseState.third !== null && hit >= 3) {
        forced[3] = true
      }
    }
  }

  const forcedOutcomes: RunnerOutcome[] = []
  for (const b of [1, 2, 3] as const) {
    if (forced[b] && runnerAt(b) !== null) {
      const forceEndBase = Math.min(b + hit, 4) as 0 | 1 | 2 | 3 | 4
      forcedOutcomes.push({ startBase: b, endBase: forceEndBase })
    }
  }

  const isDP = R.dp === true
  const extraOuts = isDP ? (result === 'TP' ? 2 : 1) : 0

  const occBases = ([1, 2, 3] as const).filter((b) => runnerAt(b) !== null)
  const dpOutBases = isDP ? occBases.slice(0, extraOuts) : []

  const ambiguous: RunnerPromptQuestion[] = []
  for (const b of [3, 2, 1] as const) {
    const runner = runnerAt(b)
    if (runner === null) continue
    if (forced[b] && !isDP) continue // silently resolved by the force cascade

    const runnerSlot = Object.keys(halfInning.atBats)
      .map(Number)
      .find((s) => halfInning.atBats[s] === runner)
    const runnerLabel =
      (runnerSlot !== undefined
        ? halfInning.lineupAtStart.battingOrder[runnerSlot]?.player.name
        : undefined) ?? `Runner on ${BASE_NAME[b]}`

    const opts: RunnerOutcomeOption[] = []
    opts.push({ label: 'Out', outcome: { startBase: b, endBase: 0 } })
    if (!isDP) {
      opts.push({ label: 'Hold ' + BASE_NAME[b], outcome: { startBase: b, endBase: b } })
    }
    for (let nb = b + 1; nb <= 3; nb++) {
      opts.push({ label: 'To ' + BASE_NAME[nb as 2 | 3], outcome: { startBase: b, endBase: nb as 2 | 3 } })
    }
    opts.push({ label: 'Score', outcome: { startBase: b, endBase: 4 } })

    let defEndBase: 0 | 1 | 2 | 3 | 4
    if (isDP) {
      defEndBase = dpOutBases.includes(b) ? 0 : (Math.min(b + 1, 4) as 0 | 1 | 2 | 3 | 4)
    } else if (R.k === 'hit') {
      defEndBase = Math.min(b + (hit || 1), 4) as 0 | 1 | 2 | 3 | 4
    } else {
      defEndBase = b
    }
    const defaultOption = opts.find((o) => o.outcome.endBase === defEndBase) ?? opts[0]!

    ambiguous.push({ runnerStartBase: b, runnerLabel, options: opts, defaultOption })
  }

  return { forced: forcedOutcomes, ambiguous, extraOuts }
}

// ── Statistics ────────────────────────────────────────────────────────────────

const HIT_CODES: readonly BatterResultCode[] = ['1B', '2B', '3B', 'HR', 'IPHR', 'GRD']
const WALK_CODES: readonly BatterResultCode[] = ['BB', 'IBB', 'HBP']
const K_CODES: readonly BatterResultCode[] = ['K', 'Kc']
const AB_ON_CODES: readonly BatterResultCode[] = ['E', 'FC', 'K3', 'CI']
const NON_AB_CODES: readonly BatterResultCode[] = ['BB', 'IBB', 'HBP', 'SH', 'SF']

export function computeBattingLine(
  state: GameState,
  side: 'away' | 'home',
  playerIndex: number,
): BattingLine {
  let ab = 0
  let h = 0
  let r = 0
  let rbi = 0
  let bb = 0
  let k = 0

  for (const half of state.innings) {
    if (half.side !== side) continue
    const entry = half.atBats[playerIndex]
    if (entry === undefined) continue
    const code = entry.intent.result
    const meta = RESULTS[code]

    const countsAsAb =
      (meta.k === 'hit' || meta.k === 'out' || AB_ON_CODES.includes(code)) &&
      !NON_AB_CODES.includes(code)
    if (countsAsAb) ab++
    if (meta.k === 'hit') h++
    if (entry.derived.run) r++
    rbi += entry.derived.rbi
    if (WALK_CODES.includes(code)) bb++
    if (K_CODES.includes(code)) k++
  }

  const avg = ab === 0 ? '---' : (h / ab).toFixed(3).replace(/^0\./, '.')
  return { ab, h, r, rbi, bb, k, avg }
}

export function computeInningStats(
  state: GameState,
  side: 'away' | 'home',
  inning: number,
): InningStats {
  const half = findHalfInning(state.innings, side, inning)
  if (half === undefined) return { runs: 0, hits: 0, walks: 0, errors: 0, lob: 0 }

  let runs = 0
  let hits = 0
  let walks = 0
  let errors = 0
  let lob = 0

  for (const ab of Object.values(half.atBats)) {
    const code = ab.intent.result
    if (ab.derived.run) runs++
    if (RESULTS[code].k === 'hit') hits++
    if (WALK_CODES.includes(code)) walks++
    if (code === 'E') errors++
    if (ab.derived.batterFinalBase >= 1 && !ab.derived.run && !ab.derived.outOnBase) lob++
  }

  return { runs, hits, walks, errors, lob }
}

export function computeLineScore(state: GameState, side: 'away' | 'home'): number[] {
  return Array.from(
    { length: state.rules.innings },
    (_, i) => computeInningStats(state, side, i + 1).runs,
  )
}
