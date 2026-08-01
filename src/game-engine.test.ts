import { describe, it, expect } from 'vitest'
import { replayEvents, resolveStream, findHalfInning } from './game-engine'
import type { GameEvent } from './types'

// Builds a game stream with GAME_CREATED + 9 away + 9 home BATTING_SLOT_SET events,
// then the provided at-bat events. Layout:
//   events[0]      = GAME_CREATED
//   events[1..9]   = away BATTING_SLOT_SET (slots 0-8)
//   events[10..18] = home BATTING_SLOT_SET (slots 0-8)
//   events[19+]    = atBatEvents
function makeStream(atBatEvents: GameEvent[]): GameEvent[] {
  const events: GameEvent[] = [
    {
      type: 'GAME_CREATED',
      id: 't',
      date: '2026-01-01',
      awayName: 'Away',
      homeName: 'Home',
      rules: { dh: false, innings: 9 },
    },
  ]
  for (let i = 0; i < 9; i++) {
    events.push({
      type: 'BATTING_SLOT_SET',
      side: 'away',
      slot: i,
      entry: { player: { num: String(i + 1), name: 'A' + i }, defensivePos: String(i + 1) },
    })
  }
  for (let i = 0; i < 9; i++) {
    events.push({
      type: 'BATTING_SLOT_SET',
      side: 'home',
      slot: i,
      entry: { player: { num: String(i + 1), name: 'H' + i }, defensivePos: String(i + 1) },
    })
  }
  return [...events, ...atBatEvents]
}

describe('computeHalfInning force algorithm', () => {
  it('runners on 2nd & 3rd, batter doubles: 3rd scores, 2nd→3rd, batter on 2nd', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '3B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '2B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 2, intent: { result: '2B' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.run).toBe(true) // slot 0 scored from 3rd
    expect(half.atBats[1]?.derived.batterFinalBase).toBe(3) // slot 1 forced to 3rd
    expect(half.atBats[2]?.derived.batterFinalBase).toBe(2) // batter on 2nd
    expect(half.atBats[2]?.derived.rbi).toBe(1)
  })

  it('runners on 2nd & 3rd with empty 1st, batter singles: no forces, runners hold', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '3B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '2B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 2, intent: { result: '1B' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.run).toBe(false)
    expect(half.atBats[0]?.derived.batterFinalBase).toBe(3) // still on 3rd
    expect(half.atBats[1]?.derived.batterFinalBase).toBe(2) // still on 2nd
    expect(half.atBats[2]?.derived.batterFinalBase).toBe(1) // batter on 1st
    expect(half.atBats[2]?.derived.rbi).toBe(0)
  })

  it('men on 1st & 2nd, GDP: runner from 1st out, runner from 2nd to 3rd, batter out', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: 'BB' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: 'BB' } },
        // After slot 1 BB: bases 1=slot1, 2=slot0 (slot 0 forced from 1st to 2nd)
        {
          type: 'AT_BAT_RECORDED',
          side: 'away',
          inning: 1,
          playerIndex: 2,
          intent: {
            result: 'DP',
            runnerOutcomes: [
              { startBase: 2, endBase: 3 }, // runner from 2nd (slot 0) advances to 3rd
              { startBase: 1, endBase: 0 }, // runner from 1st (slot 1) is out
            ],
          },
        },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.batterFinalBase).toBe(3) // slot 0 advanced to 3rd
    expect(half.atBats[0]?.derived.outOnBase).toBe(false)
    expect(half.atBats[1]?.derived.outOnBase).toBe(true) // slot 1 out at 1st
    expect(half.atBats[2]?.derived.batterFinalBase).toBe(0) // batter out
    expect(half.atBats[2]?.derived.run).toBe(false)
  })

  it('bases loaded, walk: runner from 3rd scores, all advance one, batter on 1st', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 2, intent: { result: '1B' } },
        // After 3 singles: bases 3=slot0, 2=slot1, 1=slot2
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 3, intent: { result: 'BB' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.run).toBe(true) // slot 0 scored from 3rd
    expect(half.atBats[1]?.derived.batterFinalBase).toBe(3) // slot 1 on 3rd
    expect(half.atBats[2]?.derived.batterFinalBase).toBe(2) // slot 2 on 2nd
    expect(half.atBats[3]?.derived.batterFinalBase).toBe(1) // batter on 1st
    expect(half.atBats[3]?.derived.rbi).toBe(1)
  })

  it('man on 1st, batter doubles: runner forced to 3rd, batter on 2nd', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '2B' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.batterFinalBase).toBe(3) // slot 0 on 3rd
    expect(half.atBats[0]?.derived.run).toBe(false)
    expect(half.atBats[1]?.derived.batterFinalBase).toBe(2) // batter on 2nd
    expect(half.atBats[1]?.derived.rbi).toBe(0)
  })

  it('runners on 2nd & 3rd with 1B empty, batter singles: chain broken, no forces', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '3B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '2B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 2, intent: { result: '1B' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.run).toBe(false)
    expect(half.atBats[0]?.derived.batterFinalBase).toBe(3)
    expect(half.atBats[1]?.derived.batterFinalBase).toBe(2)
    expect(half.atBats[2]?.derived.batterFinalBase).toBe(1)
  })

  it('bases loaded, grand slam: 4 runs, 4 RBI', () => {
    const state = replayEvents(
      makeStream([
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 1, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 2, intent: { result: '1B' } },
        { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 3, intent: { result: 'HR' } },
      ]),
    )
    const half = findHalfInning(state.innings, 'away', 1)!
    expect(half.atBats[0]?.derived.run).toBe(true)
    expect(half.atBats[1]?.derived.run).toBe(true)
    expect(half.atBats[2]?.derived.run).toBe(true)
    expect(half.atBats[3]?.derived.run).toBe(true)
    expect(half.atBats[3]?.derived.rbi).toBe(4)
    expect(half.atBats[3]?.derived.batterFinalBase).toBe(4)
  })
})

describe('void corrections', () => {
  it('VOID_EVENT removes a previously recorded at-bat', () => {
    const stream = makeStream([
      { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: 'GO' } },
      // index 19 = the AT_BAT_RECORDED above
      { type: 'VOID_EVENT', seq: 19 },
    ])
    const state = replayEvents(stream)
    const half = findHalfInning(state.innings, 'away', 1)
    expect(half).toBeUndefined()
  })
})

describe('resolveStream', () => {
  it('excludes the voided event and keeps the VOID_EVENT itself', () => {
    const events: GameEvent[] = [
      {
        type: 'GAME_CREATED',
        id: 'x',
        date: '2026-01-01',
        awayName: 'A',
        homeName: 'H',
        rules: { dh: false, innings: 9 },
      },
      { type: 'AT_BAT_RECORDED', side: 'away', inning: 1, playerIndex: 0, intent: { result: 'GO' } },
      { type: 'VOID_EVENT', seq: 1 },
    ]
    const effective = resolveStream(events)
    expect(effective).toHaveLength(2)
    expect(effective[0]?.type).toBe('GAME_CREATED')
    expect(effective[1]?.type).toBe('VOID_EVENT')
  })
})
