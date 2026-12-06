<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, meta, send, usePolling, type Job } from '../api'
import StateBadge from '../components/StateBadge.vue'
import { absoluteTime, formatJson, formatSpan, relativeTime } from '../format'

const route = useRoute()
const router = useRouter()
const job = ref<Job | null>(null)
const actionError = ref<string | null>(null)
const busy = ref(false)

const { error, refresh } = usePolling(async () => {
    job.value = await api<Job>(`/api/jobs/${route.params.id}`)
})

const canAct = computed(() => meta.value !== null && ! meta.value.readOnly)
const errorsNewestFirst = computed(() => [...(job.value?.errors ?? [])].reverse())
const finished = computed(() => ['completed', 'dead', 'cancelled'].includes(job.value?.state ?? ''))

const act = async (path: string, method: 'POST' | 'DELETE' = 'POST'): Promise<void> => {
    busy.value = true
    actionError.value = null

    try {
        await send(`/api/jobs/${route.params.id}${path}`, method)

        if (method === 'DELETE') {
            await router.push('/jobs')

            return
        }

        await refresh()
    } catch (failure) {
        actionError.value = failure instanceof Error ? failure.message : String(failure)
    } finally {
        busy.value = false
    }
}

const remove = async (): Promise<void> => {
    if (window.confirm(`Delete job #${route.params.id}? This cannot be undone.`)) {
        await act('', 'DELETE')
    }
}
</script>

<template>
    <p><RouterLink to="/jobs">← Jobs</RouterLink></p>
    <p v-if="error" class="error">{{ error }}</p>

    <template v-if="job">
        <h1>
            Job #{{ job.id }} <code>{{ job.task }}</code>
            <StateBadge :state="job.displayState" />
        </h1>

        <div v-if="canAct" class="toolbar">
            <button
                v-if="job.state === 'dead' || job.state === 'cancelled'"
                class="primary"
                :disabled="busy"
                @click="act('/retry')"
            >
                Retry
            </button>
            <button
                v-if="job.displayState === 'scheduled' || job.displayState === 'retrying'"
                :disabled="busy"
                @click="act('/run-now')"
            >
                Run now
            </button>
            <button v-if="job.state === 'available'" class="danger" :disabled="busy" @click="act('/cancel')">
                Cancel
            </button>
            <button v-if="finished" class="danger" :disabled="busy" @click="remove">Delete</button>
        </div>
        <p v-if="actionError" class="error">{{ actionError }}</p>

        <div class="grid-2">
            <section class="panel">
                <h2>Details</h2>
                <dl class="detail">
                    <dt>Queue</dt>
                    <dd>{{ job.queue }}</dd>
                    <dt>Priority</dt>
                    <dd>{{ job.priority }}</dd>
                    <dt>Attempts</dt>
                    <dd>{{ job.attempts }} of {{ job.maxAttempts }}</dd>
                    <dt>Backoff</dt>
                    <dd>{{ formatSpan(job.backoffBaseMs) }} doubling, max {{ formatSpan(job.backoffMaxMs) }}</dd>
                    <dt>Timeout</dt>
                    <dd>{{ formatSpan(job.timeoutMs) }}</dd>
                    <dt>Unique key</dt>
                    <dd><code>{{ job.uniqueKey ?? '–' }}</code></dd>
                    <dt>Worker</dt>
                    <dd><code>{{ job.lockedBy ?? '–' }}</code></dd>
                    <dt>Created</dt>
                    <dd :title="absoluteTime(job.createdAt)">{{ relativeTime(job.createdAt) }}</dd>
                    <dt>Run at</dt>
                    <dd :title="absoluteTime(job.runAt)">{{ relativeTime(job.runAt) }}</dd>
                    <dt>Started</dt>
                    <dd :title="absoluteTime(job.startedAt)">{{ relativeTime(job.startedAt) }}</dd>
                    <dt>Lease until</dt>
                    <dd :title="absoluteTime(job.leaseUntil)">{{ relativeTime(job.leaseUntil) }}</dd>
                    <dt>Finished</dt>
                    <dd :title="absoluteTime(job.finishedAt)">{{ relativeTime(job.finishedAt) }}</dd>
                </dl>
            </section>

            <section class="panel">
                <h2>Payload</h2>
                <pre>{{ formatJson(job.payload) }}</pre>
                <h2 style="margin-top: 16px">Result</h2>
                <pre>{{ formatJson(job.result) }}</pre>
            </section>
        </div>

        <section class="panel">
            <h2>Failed attempts ({{ job.errors.length }})</h2>
            <p v-if="job.errors.length === 0" class="muted">None.</p>
            <div v-for="entry in errorsNewestFirst" :key="`${entry.attempt}-${entry.at}`" class="attempt">
                <div>
                    <strong>Attempt {{ entry.attempt }}</strong>
                    <span class="muted" :title="absoluteTime(entry.at)"> · {{ relativeTime(entry.at) }}</span>
                    <span v-if="entry.worker" class="muted"> · <code>{{ entry.worker }}</code></span>
                </div>
                <div class="error">{{ entry.message }}</div>
                <details v-if="entry.stack">
                    <summary class="muted">Stack trace</summary>
                    <pre>{{ entry.stack }}</pre>
                </details>
            </div>
        </section>
    </template>
</template>
