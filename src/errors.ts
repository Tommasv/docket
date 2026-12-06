export class PermanentError extends Error {
    override name = 'PermanentError'
}

export class JobTimeoutError extends Error {
    override name = 'JobTimeoutError'

    constructor(timeoutMs: number) {
        super(`Job timed out after ${timeoutMs} ms`)
    }
}

export class WorkerShutdownError extends Error {
    override name = 'WorkerShutdownError'

    constructor() {
        super('Worker is shutting down')
    }
}

export class SchemaVersionError extends Error {
    override name = 'SchemaVersionError'
}
