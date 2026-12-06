import { isIP } from 'node:net'
import { DEFAULT_ALLOWED_HOSTS } from '../dashboard/hosts.js'

export type Env = Record<string, string | undefined>

export type DashboardConfig = {
    host: string
    port: number
    auth?: {
        username: string
        password: string
    }
    readOnly: boolean
    allowedHosts: string[]
}

export const MIN_PASSWORD_LENGTH = 12

const hostnamePattern = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

const value = (env: Env, name: string): string | undefined => {
    const raw = env[name]

    return raw === undefined || raw.trim() === '' ? undefined : raw.trim()
}

export const parseInteger = (raw: string, name: string, min: number, max: number): number => {
    if (! /^-?\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
        throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`)
    }

    return Number(raw)
}

export const parseBoolean = (raw: string | undefined, name: string): boolean => {
    if (raw === undefined) {
        return false
    }

    const normalized = raw.toLowerCase()

    if (normalized === '1' || normalized === 'true') {
        return true
    }

    if (normalized === '0' || normalized === 'false') {
        return false
    }

    throw new Error(`${name} must be 1, 0, true or false, got "${raw}"`)
}

export const parseAllowedHosts = (raw: string | undefined): string[] => {
    if (raw === undefined) {
        return DEFAULT_ALLOWED_HOSTS
    }

    const hosts = raw.split(',').map((host) => host.trim().toLowerCase()).filter((host) => host !== '')

    for (const host of hosts) {
        const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host

        if (isIP(bare) === 0 && ! hostnamePattern.test(host)) {
            throw new Error(
                `DOCKET_ALLOWED_HOSTS contains "${host}", which is not a host name, `
                    + 'an IP address or a pattern like *.example.com (no ports or schemes)',
            )
        }
    }

    return [...DEFAULT_ALLOWED_HOSTS, ...hosts]
}

export const validateDatabaseUrl = (env: Env): void => {
    const url = value(env, 'DATABASE_URL')

    if (url === undefined) {
        return
    }

    let protocol: string

    try {
        protocol = new URL(url).protocol
    } catch {
        throw new Error('DATABASE_URL is not a valid URL, use postgres://user:password@host:5432/database')
    }

    if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
        throw new Error(`DATABASE_URL must start with postgres:// or postgresql://, got "${protocol}//"`)
    }
}

export const readDashboardConfig = (env: Env, flags: {
    host?: string
    port?: string
} = {}): DashboardConfig => {
    validateDatabaseUrl(env)
    const user = value(env, 'DOCKET_DASHBOARD_USER')
    const password = env.DOCKET_DASHBOARD_PASSWORD ?? ''

    if ((user === undefined) !== (password === '')) {
        throw new Error('Set both DOCKET_DASHBOARD_USER and DOCKET_DASHBOARD_PASSWORD, or neither')
    }

    if (user?.includes(':') === true) {
        throw new Error('DOCKET_DASHBOARD_USER must not contain ":"')
    }

    if (user !== undefined && password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`DOCKET_DASHBOARD_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters long`)
    }

    const host = flags.host ?? value(env, 'DOCKET_LISTEN_HOST') ?? '127.0.0.1'

    if (host.startsWith('*') || (isIP(host) === 0 && ! hostnamePattern.test(host))) {
        throw new Error(`DOCKET_LISTEN_HOST must be an IP address or a host name, got "${host}"`)
    }

    const port = flags.port ?? value(env, 'DOCKET_PORT')

    return {
        host,
        port: port === undefined ? 4600 : parseInteger(port, 'DOCKET_PORT', 1, 65535),
        auth: user === undefined
            ? undefined
            : {
                username: user,
                password,
            },
        readOnly: parseBoolean(value(env, 'DOCKET_DASHBOARD_READ_ONLY'), 'DOCKET_DASHBOARD_READ_ONLY'),
        allowedHosts: parseAllowedHosts(value(env, 'DOCKET_ALLOWED_HOSTS')),
    }
}
