// Storage adapter: all localStorage access for game records, typed against GameRecord.
// Not wired to index.html in this phase — Phase 4 connects it. Imports from ./types,
// ./game-data, ./game-engine (never from app.ts or render.ts).

import type { GameRecord, GameSummary } from './types'
import { deserializeRecord, migrateFromV1, serializeRecord } from './game-data'
import { computeLineScore, replayEvents } from './game-engine'

// Keys mirror the v1 layout for backward compatibility.
const LS_INDEX = 'sb_games_index'
const LS_GAME = (id: string): string => `sb_game_${id}`
const LS_CURRENT = 'sb_current'

export function loadGamesIndex(): GameSummary[] {
  try {
    return JSON.parse(localStorage.getItem(LS_INDEX) ?? '[]') as GameSummary[]
  } catch {
    return []
  }
}

export function loadRecord(id: string): GameRecord | null {
  const raw = localStorage.getItem(LS_GAME(id))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed['version'] === 2) return deserializeRecord(raw)
    return migrateFromV1(parsed) // v1 game: migrate on load
  } catch {
    return null
  }
}

export function persistRecord(record: GameRecord): void {
  localStorage.setItem(LS_GAME(record.id), serializeRecord(record))
  localStorage.setItem(LS_CURRENT, record.id)

  // Compute the index summary from replayed state (only replay call in storage).
  const gs = replayEvents(record.events)
  const awayRuns = computeLineScore(gs, 'away').reduce((a, b) => a + b, 0)
  const homeRuns = computeLineScore(gs, 'home').reduce((a, b) => a + b, 0)
  const summary: GameSummary = {
    id: record.id,
    date: gs.date,
    awayName: gs.away.name,
    homeName: gs.home.name,
    score: `${awayRuns}-${homeRuns}`,
  }

  const index = loadGamesIndex().filter((s) => s.id !== record.id)
  index.unshift(summary)
  localStorage.setItem(LS_INDEX, JSON.stringify(index))
}

export function deleteRecord(id: string): void {
  localStorage.removeItem(LS_GAME(id))
  const index = loadGamesIndex().filter((s) => s.id !== id)
  localStorage.setItem(LS_INDEX, JSON.stringify(index))
  if (localStorage.getItem(LS_CURRENT) === id) {
    localStorage.removeItem(LS_CURRENT)
  }
}

export function exportRecord(record: GameRecord): string {
  return serializeRecord(record)
}

export function importRecord(json: string): GameRecord {
  const parsed = JSON.parse(json) as Record<string, unknown>
  if (parsed['version'] === 2) return deserializeRecord(json)
  return migrateFromV1(parsed)
}
