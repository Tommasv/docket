import { describe, expect, it } from 'vitest'
import { toInterval, toMilliseconds } from '../../src/duration.js'
import { nextRun } from '../../src/scheduler.js'

describe('toMilliseconds', () => {
    it('accepts numbers and unit strings', () => {
        expect(toMilliseconds(250)).toBe(250)
        expect(toMilliseconds('500ms')).toBe(500)
        expect(toMilliseconds('1.5s')).toBe(1500)
        expect(toMilliseconds('10m')).toBe(600_000)
        expect(toMilliseconds('2h')).toBe(7_200_000)
        expect(toMilliseconds('1d')).toBe(86_400_000)
    })

    it('rejects unknown formats', () => {
        expect(() => toMilliseconds('10 minutes' as '10m')).toThrow('Invalid duration')
    })

    it('converts to a PostgreSQL interval or null', () => {
        expect(toInterval('5s')).toBe('5000 milliseconds')
        expect(toInterval(undefined)).toBeNull()
    })
})

describe('nextRun', () => {
    it('respects the schedule timezone', () => {
        const after = new Date('2026-07-01T10:30:00Z')

        expect(nextRun('0 3 * * *', 'UTC', after).toISOString()).toBe('2026-07-02T03:00:00.000Z')
        expect(nextRun('0 3 * * *', 'Asia/Tokyo', after).toISOString()).toBe('2026-07-01T18:00:00.000Z')
    })

    it('supports a seconds field', () => {
        const after = new Date('2026-07-01T10:30:00.400Z')

        expect(nextRun('*/10 * * * * *', 'UTC', after).toISOString()).toBe('2026-07-01T10:30:10.000Z')
    })
})
