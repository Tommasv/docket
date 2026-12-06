export const DEFAULT_ALLOWED_HOSTS = ['localhost', '*.localhost', '127.0.0.1', '[::1]']

const hostnameOf = (host: string): string => {
    if (host.startsWith('[')) {
        const end = host.indexOf(']')

        return end === -1 ? host : host.slice(0, end + 1)
    }

    const colon = host.lastIndexOf(':')

    return colon === -1 ? host : host.slice(0, colon)
}

export const isAllowedHost = (allowedHosts: string[], hostHeader: string | undefined): boolean => {
    if (hostHeader === undefined || hostHeader === '') {
        return false
    }

    const hostname = hostnameOf(hostHeader.toLowerCase())

    return allowedHosts.some((pattern) => {
        return pattern.startsWith('*.')
            ? hostname.endsWith(pattern.slice(1)) && hostname.length > pattern.length - 1
            : hostname === pattern
    })
}

export const isAllowedOrigin = (allowedHosts: string[], origin: string | undefined): boolean => {
    if (origin === undefined) {
        return true
    }

    try {
        return isAllowedHost(allowedHosts, new URL(origin).host)
    } catch {
        return false
    }
}
