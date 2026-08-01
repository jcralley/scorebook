import { describe, it, expect } from 'vitest'
import { newGameRecord, serializeRecord, deserializeRecord, migrateFromV1 } from './game-data'
import { replayEvents } from './game-engine'
import type { AtBatIntent, GameEvent } from './types'

// A representative v1 game object in the shape stored by the current index.html:
//   { id, date, inning, half, away:{name,roster}, home:{name,roster}, plays:{away,home} }
//   plays[side][playerIndex][inning] = { code, hit?, endBase?, manualRbi?, adv? }
function sampleV1() {
  const roster = (prefix: string) =>
    Array.from({ length: 9 }, (_, i) => ({ num: String(i + 1), name: prefix + i, pos: String(i + 1) }))
  return {
    id: 'g1',
    date: '2026-01-01T00:00:00.000Z',
    inning: 3,
    half: 'bot',
    away: { name: 'Aways', roster: roster('A') },
    home: { name: 'Homes', roster: roster('H') },
    plays: {
      away: {
        '0': {
          '1': { code: '1B' },
          '2': { code: 'ꓘ' },
        },
        '1': {
          '1': { code: 'SAC', adv: { '1': 2 } },
        },
        '2': {
          '1': { code: '2B', adv: { '2': 4, '3': 4 } },
        },
      },
      home: {
        '0': { '2': { code: 'HR' } },
      },
    },
  }
}

describe('newGameRecord', () => {
  it('emits GAME_CREATED + 18 BATTING_SLOT_SET events', () => {
    const record = newGameRecord('id1', '2026-01-01', 'A', 'H', { dh: false, innings: 9 })
    expect(record.version).toBe(2)
    expect(record.id).toBe('id1')
    expect(record.events).toHaveLength(19)
    expect(record.events[0]?.type).toBe('GAME_CREATED')
    const slotSets = record.events.filter((e) => e.type === 'BATTING_SLOT_SET')
    expect(slotSets).toHaveLength(18)
    // Replay produces a valid, empty-lineup game.
    const state = replayEvents(record.events)
    expect(state.away.battingOrder).toHaveLength(9)
    expect(state.rules.innings).toBe(9)
  })
})

describe('serialize / deserialize round-trip', () => {
  it('produces an equivalent record', () => {
    const record = newGameRecord('rt', '2026-02-02', 'X', 'Y', { dh: true, innings: 7 })
    const restored = deserializeRecord(serializeRecord(record))
    expect(restored).toEqual(record)
  })
})

describe('migrateFromV1', () => {
  it('returns a version-2 record that replays without throwing', () => {
    const record = migrateFromV1(sampleV1())
    expect(record.version).toBe(2)
    expect(record.id).toBe('g1')
    expect(() => replayEvents(record.events)).not.toThrow()
  })

  it('maps ꓘ → Kc and SAC → SH', () => {
    const record = migrateFromV1(sampleV1())
    const results = record.events
      .filter((e): e is Extract<GameEvent, { type: 'AT_BAT_RECORDED' }> => e.type === 'AT_BAT_RECORDED')
      .map((e) => e.intent.result)
    expect(results).toContain('Kc')
    expect(results).toContain('SH')
    expect(results).not.toContain('ꓘ')
    expect(results).not.toContain('SAC')
  })

  it('converts an adv map to runnerOutcomes', () => {
    const record = migrateFromV1(sampleV1())
    const doubleAtBat = record.events.find(
      (e): e is Extract<GameEvent, { type: 'AT_BAT_RECORDED' }> =>
        e.type === 'AT_BAT_RECORDED' && e.side === 'away' && e.playerIndex === 2,
    )
    const outcomes = (doubleAtBat?.intent as AtBatIntent).runnerOutcomes ?? []
    expect(outcomes).toHaveLength(2)
    expect(outcomes).toContainEqual({ startBase: 2, endBase: 4 })
    expect(outcomes).toContainEqual({ startBase: 3, endBase: 4 })
  })

  it('orders at-bats inning-first then playerIndex-ascending', () => {
    const record = migrateFromV1(sampleV1())
    const awayAtBats = record.events.filter(
      (e): e is Extract<GameEvent, { type: 'AT_BAT_RECORDED' }> =>
        e.type === 'AT_BAT_RECORDED' && e.side === 'away',
    )
    // inning 1: slots 0,1,2 ; inning 2: slot 0
    expect(awayAtBats.map((e) => [e.inning, e.playerIndex])).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
    ])
  })

  it('does not throw on a malformed/empty legacy object', () => {
    expect(() => migrateFromV1({})).not.toThrow()
    expect(() => migrateFromV1(null)).not.toThrow()
    expect(() => migrateFromV1({ plays: { away: { x: { '1': {} } } } })).not.toThrow()
  })

  it('unknown result codes fall back to GO', () => {
    const record = migrateFromV1({
      id: 'u',
      away: { name: '', roster: [] },
      home: { name: '', roster: [] },
      plays: { away: { '0': { '1': { code: 'ZZZ' } } }, home: {} },
    })
    const first = record.events.find(
      (e): e is Extract<GameEvent, { type: 'AT_BAT_RECORDED' }> => e.type === 'AT_BAT_RECORDED',
    )
    expect(first?.intent.result).toBe('GO')
  })
})
