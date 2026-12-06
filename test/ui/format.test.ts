import { describe, expect, it } from 'vitest'
import { formatSpan, relativeTime } from '../../ui/src/format'

describe('format', () => {
    it('formats spans with the largest fitting unit', () => {
        expect(formatSpan(250)).toBe('250 ms')
        expect(formatSpan(42_000)).toBe('42 s')
        expect(formatSpan(5 * 60_000)).toBe('5 min')
        expect(formatSpan(3 * 3_600_000)).toBe('3 h')
        expect(formatSpan(2 * 86_400_000)).toBe('2 d')
    })

    it('formats times relative to now', () => {
        const now = Date.parse('2026-07-01T12:00:00Z')

        expect(relativeTime(null, now)).toBe('–')
        expect(relativeTime('2026-07-01T12:00:00.500Z', now)).toBe('now')
        expect(relativeTime('2026-07-01T12:00:30Z', now)).toBe('in 30 s')
        expect(relativeTime('2026-07-01T11:50:00Z', now)).toBe('10 min ago')
    })
})
