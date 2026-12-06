const steps: [number, string][] = [
    [60, 's'],
    [60, 'min'],
    [24, 'h'],
    [Number.POSITIVE_INFINITY, 'd'],
]

export const formatSpan = (ms: number): string => {
    let value = Math.abs(ms) / 1000

    if (value < 1) {
        return `${Math.round(Math.abs(ms))} ms`
    }

    for (const [size, unit] of steps) {
        if (value < size) {
            return `${Math.floor(value)} ${unit}`
        }

        value /= size
    }

    return `${Math.floor(value)} d`
}

export const relativeTime = (iso: string | null, now = Date.now()): string => {
    if (iso === null) {
        return '–'
    }

    const diff = new Date(iso).getTime() - now

    if (Math.abs(diff) < 1000) {
        return 'now'
    }

    return diff > 0 ? `in ${formatSpan(diff)}` : `${formatSpan(diff)} ago`
}

export const absoluteTime = (iso: string | null): string => {
    return iso === null ? '–' : new Date(iso).toLocaleString()
}

export const formatJson = (value: unknown): string => {
    return value === null || value === undefined ? '–' : JSON.stringify(value, null, 2)
}
