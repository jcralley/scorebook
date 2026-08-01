// Data layer: constructors, serialization, and v1→v2 migration.
// Produces and consumes GameRecord event streams. Imports only from ./types.
// No engine logic — derived fields are always recomputed by the engine from intents.

import type {
  AtBatIntent,
  BatterResultCode,
  GameEvent,
  GameRecord,
  GameRules,
  RunnerOutcome,
} from './types'

// ── Constructors ──────────────────────────────────────────────────────────────

export function newGameRecord(
  id: string,
  date: string,
  awayName: string,
  homeName: string,
  rules: GameRules,
): GameRecord {
  const events: GameEvent[] = [
    { type: 'GAME_CREATED', id, date, awayName, homeName, rules },
  ]
  for (const side of ['away', 'home'] as const) {
    for (let slot = 0; slot < 9; slot++) {
      events.push({
        type: 'BATTING_SLOT_SET',
        side,
        slot,
        entry: { player: { num: '', name: '' }, defensivePos: null },
      })
    }
  }
  return { version: 2, id, events }
}

// ── Serialization ─────────────────────────────────────────────────────────────

export function serializeRecord(record: GameRecord): string {
  return JSON.stringify(record)
}

export function deserializeRecord(json: string): GameRecord {
  return JSON.parse(json) as GameRecord
}

// ── v1 → v2 migration ─────────────────────────────────────────────────────────

// Maps v1 result codes to v2 BatterResultCode. Codes absent here fall back to 'GO'.
const CODE_MAP: Record<string, BatterResultCode> = {
  '1B': '1B',
  '2B': '2B',
  '3B': '3B',
  HR: 'HR',
  K: 'K',
  ꓘ: 'Kc',
  GO: 'GO',
  FO: 'FO',
  LO: 'LO',
  PO: 'PO',
  BB: 'BB',
  HBP: 'HBP',
  E: 'E',
  FC: 'FC',
  SF: 'SF',
  SAC: 'SH',
  DP: 'DP',
  TP: 'TP',
}

function convertCode(v1Code: string): BatterResultCode {
  const mapped = CODE_MAP[v1Code]
  if (mapped === undefined) {
    console.warn(`migrateFromV1: unknown v1 result code "${v1Code}", defaulting to GO`)
    return 'GO'
  }
  return mapped
}

function convertAdv(adv: unknown): RunnerOutcome[] | undefined {
  if (!adv || typeof adv !== 'object') return undefined
  const outcomes: RunnerOutcome[] = []
  for (const [fromBaseStr, dest] of Object.entries(adv as Record<string, unknown>)) {
    const startBase = Number(fromBaseStr)
    if (startBase < 1 || startBase > 3) continue
    const endBase: 0 | 1 | 2 | 3 | 4 =
      dest === 'out'
        ? 0
        : typeof dest === 'number'
          ? (Math.min(Math.max(dest, 0), 4) as 0 | 1 | 2 | 3 | 4)
          : 0
    outcomes.push({ startBase: startBase as 1 | 2 | 3, endBase })
    // outSequence: not recoverable from v1 — omit
  }
  return outcomes.length > 0 ? outcomes : undefined
}

function convertCell(cell: Record<string, unknown>): AtBatIntent {
  const result = convertCode(String(cell['code'] ?? 'GO'))
  const rawHit = cell['hit']
  const hitBases =
    typeof rawHit === 'number' && rawHit >= 1 && rawHit <= 4 ? (rawHit as 1 | 2 | 3 | 4) : undefined
  const rawEnd = cell['endBase']
  const endBase =
    typeof rawEnd === 'number' ? (Math.min(Math.max(rawEnd, 0), 4) as 0 | 1 | 2 | 3 | 4) : undefined
  const rbiOverride = typeof cell['manualRbi'] === 'number' ? cell['manualRbi'] : undefined
  const runnerOutcomes = convertAdv(cell['adv'])

  const intent: AtBatIntent = { result }
  if (hitBases !== undefined) intent.hitBases = hitBases
  if (endBase !== undefined) intent.endBase = endBase
  if (rbiOverride !== undefined) intent.rbiOverride = rbiOverride
  if (runnerOutcomes !== undefined) intent.runnerOutcomes = runnerOutcomes
  return intent
}

// Converts a v1 game object (as stored in localStorage by the current index.html) into a
// v2 GameRecord with a synthetic event stream. Tolerant of missing/malformed fields — it
// must not throw for any shape a real saved game might produce.
export function migrateFromV1(legacyGame: unknown): GameRecord {
  // Loose access is intentional: v1 data is untyped JSON.
  const g = legacyGame as any
  const id = String(g?.id ?? '')
  const date = String(g?.date ?? '')

  const events: GameEvent[] = [
    {
      type: 'GAME_CREATED',
      id,
      date,
      awayName: String(g?.away?.name ?? ''),
      homeName: String(g?.home?.name ?? ''),
      rules: { dh: false, innings: 9 },
    },
  ]

  for (const side of ['away', 'home'] as const) {
    for (let slot = 0; slot < 9; slot++) {
      const r = g?.[side]?.roster?.[slot] ?? {}
      events.push({
        type: 'BATTING_SLOT_SET',
        side,
        slot,
        entry: {
          player: { num: String(r.num ?? ''), name: String(r.name ?? '') },
          defensivePos: r.pos || null,
        },
      })
    }
  }

  for (const side of ['away', 'home'] as const) {
    const plays = g?.plays?.[side] ?? {}
    const piKeys = Object.keys(plays)
      .map(Number)
      .filter((n) => !Number.isNaN(n))
      .sort((a, b) => a - b)
    for (let inning = 1; inning <= 9; inning++) {
      for (const pi of piKeys) {
        const cell = plays[String(pi)]?.[String(inning)]
        if (cell && typeof cell.code === 'string' && cell.code.length > 0) {
          events.push({
            type: 'AT_BAT_RECORDED',
            side,
            inning,
            playerIndex: pi,
            intent: convertCell(cell as Record<string, unknown>),
          })
        }
      }
    }
  }

  events.push({
    type: 'INNING_CHANGED',
    inning: typeof g?.inning === 'number' ? g.inning : 1,
    half: g?.half === 'bot' ? 'bot' : 'top',
  })

  return { version: 2, id, events }
}
