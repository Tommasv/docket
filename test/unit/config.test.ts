import { describe, expect, it } from 'vitest'
import { parseAllowedHosts, readDashboardConfig, validateDatabaseUrl } from '../../src/cli/config.js'
import { DEFAULT_ALLOWED_HOSTS, isAllowedHost, isAllowedOrigin } from '../../src/dashboard/hosts.js'

describe('readDashboardConfig', () => {
    it('listens on 127.0.0.1:4600 without auth by default', () => {
        expect(readDashboardConfig({})).toEqual({
            host: '127.0.0.1',
            port: 4600,
            auth: undefined,
            readOnly: false,
            allowedHosts: DEFAULT_ALLOWED_HOSTS,
        })
    })

    it('reads every variable', () => {
        expect(readDashboardConfig({
            DATABASE_URL: 'postgresql://docket:secret@db:5432/docket',
            DOCKET_LISTEN_HOST: '0.0.0.0',
            DOCKET_PORT: '8080',
            DOCKET_DASHBOARD_USER: 'ops',
            DOCKET_DASHBOARD_PASSWORD: 'a-long-password',
            DOCKET_DASHBOARD_READ_ONLY: 'true',
            DOCKET_ALLOWED_HOSTS: 'jobs.example.com, *.internal.example',
        })).toEqual({
            host: '0.0.0.0',
            port: 8080,
            auth: {
                username: 'ops',
                password: 'a-long-password',
            },
            readOnly: true,
            allowedHosts: [...DEFAULT_ALLOWED_HOSTS, 'jobs.example.com', '*.internal.example'],
        })
    })

    it('lets the command line flags win over the environment', () => {
        expect(readDashboardConfig({
            DOCKET_LISTEN_HOST: '0.0.0.0',
            DOCKET_PORT: '8080',
        }, {
            host: '::1',
            port: '4700',
        })).toMatchObject({
            host: '::1',
            port: 4700,
        })
    })

    it.each([
        [{
            DOCKET_PORT: 'abc',
        }, 'DOCKET_PORT must be a whole number from 1 to 65535, got "abc"'],
        [{
            DOCKET_PORT: '70000',
        }, 'DOCKET_PORT must be a whole number'],
        [{
            DOCKET_PORT: '80.5',
        }, 'DOCKET_PORT must be a whole number'],
        [{
            DOCKET_DASHBOARD_READ_ONLY: 'yes',
        }, 'DOCKET_DASHBOARD_READ_ONLY must be 1, 0, true or false, got "yes"'],
        [{
            DOCKET_DASHBOARD_USER: 'ops',
        }, 'Set both DOCKET_DASHBOARD_USER and DOCKET_DASHBOARD_PASSWORD, or neither'],
        [{
            DOCKET_DASHBOARD_PASSWORD: 'a-long-password',
        }, 'Set both DOCKET_DASHBOARD_USER and DOCKET_DASHBOARD_PASSWORD, or neither'],
        [{
            DOCKET_DASHBOARD_USER: 'ops',
            DOCKET_DASHBOARD_PASSWORD: 'short',
        }, 'DOCKET_DASHBOARD_PASSWORD must be at least 12 characters long'],
        [{
            DOCKET_DASHBOARD_USER: 'ops:team',
            DOCKET_DASHBOARD_PASSWORD: 'a-long-password',
        }, 'DOCKET_DASHBOARD_USER must not contain ":"'],
        [{
            DOCKET_LISTEN_HOST: 'http://0.0.0.0',
        }, 'DOCKET_LISTEN_HOST must be an IP address or a host name'],
        [{
            DOCKET_ALLOWED_HOSTS: 'https://jobs.example.com',
        }, 'DOCKET_ALLOWED_HOSTS contains "https://jobs.example.com"'],
        [{
            DOCKET_ALLOWED_HOSTS: 'jobs.example.com:443',
        }, 'DOCKET_ALLOWED_HOSTS contains "jobs.example.com:443"'],
        [{
            DATABASE_URL: 'mysql://root@db/docket',
        }, 'DATABASE_URL must start with postgres:// or postgresql://'],
    ])('rejects %j', (env, message) => {
        expect(() => readDashboardConfig(env)).toThrow(message)
    })

    it('accepts IP addresses in DOCKET_ALLOWED_HOSTS', () => {
        expect(parseAllowedHosts('10.0.0.5,[fd00::1]')).toEqual([...DEFAULT_ALLOWED_HOSTS, '10.0.0.5', '[fd00::1]'])
    })

    it('rejects a DATABASE_URL that is not a URL', () => {
        expect(() => validateDatabaseUrl({
            DATABASE_URL: 'db:5432',
        })).toThrow('DATABASE_URL')
    })
})

describe('isAllowedHost', () => {
    const allowed = [...DEFAULT_ALLOWED_HOSTS, 'jobs.example.com', '*.internal.example']

    it.each([
        'localhost',
        'localhost:4600',
        'docket.localhost:4600',
        '127.0.0.1:4600',
        '[::1]:4600',
        'JOBS.example.com',
        'a.internal.example',
    ])('allows %s', (host) => {
        expect(isAllowedHost(allowed, host)).toBe(true)
    })

    it.each([
        undefined,
        '',
        'evil.example',
        'jobs.example.com.evil.example',
        'internal.example',
        'xinternal.example',
        '192.168.1.10:4600',
    ])('refuses %s', (host) => {
        expect(isAllowedHost(allowed, host)).toBe(false)
    })

    it('checks the origin against the same list', () => {
        expect(isAllowedOrigin(allowed, undefined)).toBe(true)
        expect(isAllowedOrigin(allowed, 'http://localhost:4600')).toBe(true)
        expect(isAllowedOrigin(allowed, 'https://jobs.example.com')).toBe(true)
        expect(isAllowedOrigin(allowed, 'https://evil.example')).toBe(false)
        expect(isAllowedOrigin(allowed, 'null')).toBe(false)
    })
})
