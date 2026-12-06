export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`

const units: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
}

export const toMilliseconds = (duration: Duration): number => {
    if (typeof duration === 'number') {
        return duration
    }

    const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration)

    if (match === null) {
        throw new Error(`Invalid duration "${duration}", use e.g. 500ms, 30s, 10m, 2h or 1d`)
    }

    return Number(match[1]) * units[match[2]]
}

export const toInterval = (duration: Duration | undefined): string | null => {
    return duration === undefined ? null : `${toMilliseconds(duration)} milliseconds`
}
