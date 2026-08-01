import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadGamesIndex,
  loadRecord,
  persistRecord,
  deleteRecord,
  exportRecord,
  importRecord,
} from './storage'
import { newGameRecord } from './game-data'

// Minimal in-memory localStorage so the storage adapter can run under vitest's node
// environment without pulling in jsdom.
class MemoryStorage {
  private store = new Map<string, string>()
  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value))
  }
  removeItem(key: string): void {
    this.store.delete(key)
  }
  clear(): void {
    this.store.clear()
  }
  key(i: number): string | null {
    return [...this.store.keys()][i] ?? null
  }
  get length(): number {
    return this.store.size
  }
}

beforeEach(() => {
  ;(globalThis as unknown as { localStorage: Storage }).localStorage =
    new MemoryStorage() as unknown as Storage
})

// A v1 game object as stored by the current index.html.
function sampleV1() {
  const roster = (p: string) =>
    Array.from({ length: 9 }, (_, i) => ({ num: String(i + 1), name: p + i, pos: String(i + 1) }))
  return {
    id: 'v1game',
    date: '2026-01-01T00:00:00.000Z',
    inning: 1,
    half: 'top',
    away: { name: 'Aways', roster: roster('A') },
    home: { name: 'Homes', roster: roster('H') },
    plays: { away: { '0': { '1': { code: '1B' } } }, home: {} },
  }
}

describe('loadGamesIndex', () => {
  it('returns an empty array when nothing is saved', () => {
    expect(loadGamesIndex()).toEqual([])
  })
})

describe('persistRecord', () => {
  it('writes valid version-2 JSON and updates the index and current pointer', () => {
    const record = newGameRecord('p1', '2026-03-03', 'Aw', 'Hm', { dh: false, innings: 9 })
    persistRecord(record)

    const raw = localStorage.getItem('sb_game_p1')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw as string)
    expect(parsed.version).toBe(2)

    expect(localStorage.getItem('sb_current')).toBe('p1')

    const index = loadGamesIndex()
    expect(index).toHaveLength(1)
    expect(index[0]?.id).toBe('p1')
    expect(index[0]?.score).toBe('0-0')
  })

  it('replaces the existing index entry for the same id (no duplicates)', () => {
    const record = newGameRecord('dup', '2026-03-03', 'Aw', 'Hm', { dh: false, innings: 9 })
    persistRecord(record)
    persistRecord(record)
    expect(loadGamesIndex().filter((s) => s.id === 'dup')).toHaveLength(1)
  })
})

describe('loadRecord', () => {
  it('round-trips a persisted v2 record', () => {
    const record = newGameRecord('r1', '2026-03-03', 'Aw', 'Hm', { dh: false, innings: 9 })
    persistRecord(record)
    const loaded = loadRecord('r1')
    expect(loaded).not.toBeNull()
    expect(loaded?.version).toBe(2)
    expect(loaded).toEqual(record)
  })

  it('returns null for an unknown id', () => {
    expect(loadRecord('nope')).toBeNull()
  })

  it('migrates v1 data on load and returns a version-2 record', () => {
    localStorage.setItem('sb_game_v1game', JSON.stringify(sampleV1()))
    const loaded = loadRecord('v1game')
    expect(loaded).not.toBeNull()
    expect(loaded?.version).toBe(2)
    expect(loaded?.events[0]?.type).toBe('GAME_CREATED')
  })
})

describe('deleteRecord', () => {
  it('removes the game, its index entry, and clears current if it matches', () => {
    const record = newGameRecord('d1', '2026-03-03', 'Aw', 'Hm', { dh: false, innings: 9 })
    persistRecord(record)
    deleteRecord('d1')
    expect(localStorage.getItem('sb_game_d1')).toBeNull()
    expect(loadGamesIndex().find((s) => s.id === 'd1')).toBeUndefined()
    expect(localStorage.getItem('sb_current')).toBeNull()
  })
})

describe('export / import', () => {
  it('exportRecord serializes to JSON that importRecord round-trips', () => {
    const record = newGameRecord('e1', '2026-03-03', 'Aw', 'Hm', { dh: false, innings: 9 })
    const json = exportRecord(record)
    expect(importRecord(json)).toEqual(record)
  })

  it('importRecord migrates a v1 JSON string to a v2 record', () => {
    const loaded = importRecord(JSON.stringify(sampleV1()))
    expect(loaded.version).toBe(2)
    expect(loaded.id).toBe('v1game')
  })
})
