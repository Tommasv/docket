import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Docket, SchemaVersionError } from '../../src/index.js'
import { DATABASE_URL, destroyTestDocket } from '../helpers.js'

const dockets: Docket[] = []

const create = (schema: string): Docket => {
    const docket = new Docket({
        connectionString: DATABASE_URL,
        schema,
    })
    dockets.push(docket)

    return docket
}

afterEach(async () => {
    if (dockets.length === 0) {
        return
    }

    await destroyTestDocket(dockets[0])
    await Promise.all(dockets.slice(1).map((docket) => docket.close()))
    dockets.length = 0
})

describe('migrations', () => {
    it('apply once even when several processes migrate at the same time', async () => {
        const schema = `docket_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`
        const results = await Promise.all([0, 1, 2].map(() => create(schema).migrate()))

        expect(results.filter((applied) => applied.length > 0)).toEqual([[1]])
        expect(await dockets[0].migrate()).toEqual([])
        await expect(dockets[0].assertSchema()).resolves.toBeUndefined()
    })

    it('refuse to work with a schema that is not migrated', async () => {
        const docket = create(`docket_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`)

        await expect(docket.assertSchema()).rejects.toBeInstanceOf(SchemaVersionError)
        await expect(docket.worker({
            tasks: {},
        }).start()).rejects.toThrow('Run "docket migrate" first')
    })

    it('refuse to work with a schema newer than the code', async () => {
        const docket = create(`docket_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`)
        await docket.migrate()
        await docket.pool.query(`INSERT INTO ${docket.schema}.migrations (version, name) VALUES (9999, 'future')`)

        await expect(docket.assertSchema()).rejects.toThrow('Upgrade Docket')
    })

    it('reject unsafe schema names', () => {
        expect(() => create('Robert"; DROP TABLE x')).toThrow('Invalid schema name')
    })
})
