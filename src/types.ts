// Shared type definitions for the scorebook engine, data, and presentation layers.
// This module contains no logic and imports nothing from other project modules.

// ── Primitives ────────────────────────────────────────────────────────────────

export type Position = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
export type BattedBallType = 'ground' | 'fly' | 'line' | 'pop' | 'bunt' | 'none'
export type FieldingTouch = { fielder: Position }
export type FieldingSequence = {
  battedBallType: BattedBallType
  touches: FieldingTouch[]
}

export type RunnerOutcome = {
  startBase: 1 | 2 | 3
  endBase: 0 | 1 | 2 | 3 | 4 // 0 = out, 4 = scored
  outSequence?: number // 1-indexed order in a DP/TP
  fieldingSequence?: FieldingSequence
}

export type BatterResultCode =
  | '1B' | '2B' | '3B' | 'HR' | 'IPHR' | 'GRD'
  | 'BB' | 'IBB' | 'HBP' | 'CI'
  | 'E'
  | 'FC'
  | 'K3'
  | 'K' | 'Kc'
  | 'GO' | 'FO' | 'LO' | 'PO' | 'BO'
  | 'SH' | 'SF' | 'IFF'
  | 'DP' | 'TP'

export type AtBatIntent = {
  result: BatterResultCode
  fieldingSequence?: FieldingSequence
  errorFielder?: Position
  hitBases?: 1 | 2 | 3 | 4
  endBase?: 0 | 1 | 2 | 3 | 4
  runnerOutcomes?: RunnerOutcome[]
  rbiOverride?: number
  sacFly?: boolean
}

export type BetweenPitchEvent =
  | { type: 'SB'; startBase: 1 | 2 | 3; toBase: 2 | 3 | 4 }
  | { type: 'CS'; startBase: 1 | 2 | 3; atBase: 2 | 3 | 4; fieldingSequence: FieldingSequence }
  | { type: 'PKO'; startBase: 1 | 2 | 3; fieldingSequence: FieldingSequence }
  | { type: 'WP' | 'PB' | 'BK'; advances: { from: 1 | 2 | 3; to: 2 | 3 | 4 }[] }
  | { type: 'DI'; startBase: 1 | 2 | 3; toBase: 2 | 3 | 4 }
  | { type: 'OA'; startBase: 1 | 2 | 3; atBase: 1 | 2 | 3 | 4; fieldingSequence: FieldingSequence }

export type PitchResult =
  | { type: 'B' } // ball
  | { type: 'S' } // called strike
  | { type: 'Ss' } // swinging strike
  | { type: 'F' } // foul
  | { type: 'T' } // foul tip
  | { type: 'IP' } // ball in play (terminal)

export type Player = { num: string; name: string }

export type BattingSlot = {
  player: Player
  defensivePos: string | null // null = DH (bats but holds no defensive position)
}

export type GameRules = {
  dh: boolean
  innings: number
}

// ── Event Stream ──────────────────────────────────────────────────────────────

export type GameEvent =
  | {
      type: 'GAME_CREATED'
      id: string
      date: string
      awayName: string
      homeName: string
      rules: GameRules
    }
  | { type: 'BATTING_SLOT_SET'; side: 'away' | 'home'; slot: number; entry: BattingSlot }
  | { type: 'TEAM_RENAMED'; side: 'away' | 'home'; name: string }
  | { type: 'PITCHER_SET'; side: 'away' | 'home'; pitcher: Player }
  | { type: 'DH_VACATED'; side: 'away' | 'home'; slot: number; newDefensivePos: string }
  | {
      type: 'AT_BAT_RECORDED'
      side: 'away' | 'home'
      inning: number
      playerIndex: number
      intent: AtBatIntent
    }
  | { type: 'AT_BAT_CLEARED'; side: 'away' | 'home'; inning: number; playerIndex: number }
  | {
      type: 'PITCH_RECORDED'
      side: 'away' | 'home'
      inning: number
      playerIndex: number
      pitch: PitchResult
    }
  | {
      type: 'BETWEEN_PITCH_RECORDED'
      side: 'away' | 'home'
      inning: number
      afterPlayerIndex: number
      event: BetweenPitchEvent
    }
  | { type: 'INNING_CHANGED'; inning: number; half: 'top' | 'bot' }
  | { type: 'VOID_EVENT'; seq: number }
  | { type: 'NOTE'; text: string }

export type GameRecord = {
  readonly version: 2
  readonly id: string
  readonly events: readonly GameEvent[]
}

// ── Derived types (engine output; NEVER stored) ───────────────────────────────

export type AtBat = {
  intent: AtBatIntent
  derived: {
    batterFinalBase: 0 | 1 | 2 | 3 | 4
    run: boolean
    rbi: number
    outOnBase: boolean
  }
}

// lineupAtStart is a snapshot of the TeamState at the start of this half-inning,
// captured by applyEvent on the first AT_BAT_RECORDED for this (side, inning) pair.
// computeHalfInning uses it to resolve which player occupies each batting slot.
export type HalfInning = {
  side: 'away' | 'home'
  inning: number
  lineupAtStart: TeamState
  atBats: Record<number, AtBat> // keyed by batting slot 0–8 (sparse)
  betweenPitchEvents: BetweenPitchEvent[]
}

export type TeamState = {
  name: string
  battingOrder: BattingSlot[] // always 9 entries; index = slot (0 = leadoff)
  pitcher: Player | null // non-null only in DH games
  dhActive: boolean // false after DH_VACATED; always false in non-DH games
}

// GameState.innings is a FLAT ARRAY of HalfInning objects.
// There is NO state.away.innings or state.home.innings.
// Look up a half-inning with findHalfInning(state.innings, side, inning).
export type GameState = {
  id: string
  date: string
  rules: GameRules
  away: TeamState
  home: TeamState
  innings: HalfInning[]
  currentInning: number
  currentHalf: 'top' | 'bot'
}

// ── Supporting types ──────────────────────────────────────────────────────────

export type BaseState = {
  first: AtBat | null
  second: AtBat | null
  third: AtBat | null
  outs: number
}

export type BattingLine = {
  ab: number
  h: number
  r: number
  rbi: number
  bb: number
  k: number
  avg: string
}

export type InningStats = {
  runs: number
  hits: number
  walks: number
  errors: number
  lob: number
}

export type RunnerOutcomeOption = { label: string; outcome: RunnerOutcome }

export type RunnerPromptQuestion = {
  runnerStartBase: 1 | 2 | 3
  runnerLabel: string
  options: RunnerOutcomeOption[]
  defaultOption: RunnerOutcomeOption
}

export type RunnerPromptPlan = {
  forced: RunnerOutcome[]
  ambiguous: RunnerPromptQuestion[]
  extraOuts: number
}

export type GameSummary = {
  id: string
  date: string
  awayName: string
  homeName: string
  score: string
}

export type AtBatEditContext = {
  side: 'away' | 'home'
  inning: number
  playerIndex: number
  result: BatterResultCode | null
  hitBases: 1 | 2 | 3 | 4 | null
  endBase: 0 | 1 | 2 | 3 | 4 | null
  rbi: number
}

export type RunnerEditContext = {
  plan: RunnerPromptPlan
  answers: RunnerOutcome[]
  currentQuestionIndex: number
}

export type UIState = {
  activeModal: 'atbat' | 'runners' | 'roster' | 'games' | null
  atBatCtx: AtBatEditContext | null
  runnerCtx: RunnerEditContext | null
  rosterSide: 'away' | 'home'
}

export type AppState = {
  record: GameRecord | null // source of truth; only this is stored
  gameState: GameState | null // derived; never stored
  view: 'away' | 'home'
  savedGamesIndex: GameSummary[]
  ui: UIState
}
