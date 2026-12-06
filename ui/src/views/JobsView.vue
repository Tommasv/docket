<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, DISPLAY_STATES, meta, send, usePolling, type Job, type JobPage, type Overview } from '../api'
import StateBadge from '../components/StateBadge.vue'
import { relativeTime } from '../format'

const route = useRoute()
const router = useRouter()
const jobs = ref<Job[]>([])
const nextCursor = ref<number | null>(null)
const pages = ref(1)
const names = ref<Overview['names']>({
    queues: [],
    tasks: [],
})
const message = ref<string | null>(null)

const filter = computed(() => ({
    queue: String(route.query.queue ?? ''),
    task: String(route.query.task ?? ''),
    state: String(route.query.state ?? ''),
    search: String(route.query.search ?? ''),
}))

const queryString = (before?: number): string => {
    const params = new URLSearchParams()

    for (const [key, value] of Object.entries(filter.value)) {
        if (value !== '') {
            params.set(key, value)
        }
    }

    if (before !== undefined) {
        params.set('before', String(before))
    }

    return params.toString()
}

const loadFirstPage = async (): Promise<void> => {
    const page = await api<JobPage>(`/api/jobs?${queryString()}`)
    jobs.value = page.jobs
    nextCursor.value = page.nextCursor
    pages.value = 1
}

const { error, refresh } = usePolling(async () => {
    if (pages.value === 1) {
        await loadFirstPage()
    }

    names.value = (await api<Overview>('/api/overview')).names
})

watch(filter, () => void loadFirstPage().catch((failure: Error) => {
    error.value = failure.message
}))

const loadMore = async (): Promise<void> => {
    if (nextCursor.value === null) {
        return
    }

    const page = await api<JobPage>(`/api/jobs?${queryString(nextCursor.value)}`)
    jobs.value.push(...page.jobs)
    nextCursor.value = page.nextCursor
    pages.value++
}

const setFilter = (key: string, value: string): void => {
    void router.replace({
        query: {
            ...route.query,
            [key]: value === '' ? undefined : value,
        },
    })
}

const retryAll = async (): Promise<void> => {
    if (! window.confirm('Retry all dead jobs matching the queue and task filter (up to 1000)?')) {
        return
    }

    const result = await send<{
        retried: number
        skipped: number
    }>('/api/jobs/retry', 'POST', {
        queue: filter.value.queue,
        task: filter.value.task,
    })
    message.value = `Retried ${result.retried} job(s)${result.skipped > 0 ? `, skipped ${result.skipped}` : ''}.`
    await refresh()
}

const lastError = (job: Job): string => job.errors.length === 0 ? '' : job.errors[job.errors.length - 1].message
</script>

<template>
    <h1>Jobs</h1>

    <div class="toolbar">
        <label>
            Queue
            <select :value="filter.queue" @change="setFilter('queue', ($event.target as HTMLSelectElement).value)">
                <option value="">all</option>
                <option v-for="queue in names.queues" :key="queue" :value="queue">{{ queue }}</option>
            </select>
        </label>
        <label>
            Task
            <select :value="filter.task" @change="setFilter('task', ($event.target as HTMLSelectElement).value)">
                <option value="">all</option>
                <option v-for="task in names.tasks" :key="task" :value="task">{{ task }}</option>
            </select>
        </label>
        <label>
            State
            <select :value="filter.state" @change="setFilter('state', ($event.target as HTMLSelectElement).value)">
                <option value="">all</option>
                <option v-for="state in DISPLAY_STATES" :key="state" :value="state">{{ state }}</option>
            </select>
        </label>
        <label>
            Job ID or unique key
            <input
                type="search"
                :value="filter.search"
                @change="setFilter('search', ($event.target as HTMLInputElement).value)"
            >
        </label>
        <button v-if="filter.state === 'dead' && ! meta?.readOnly && jobs.length > 0" class="primary" @click="retryAll">
            Retry all dead
        </button>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="message" class="muted">{{ message }}</p>

    <section class="panel">
        <table v-if="jobs.length > 0" class="stack">
            <thead>
                <tr>
                    <th class="num">ID</th>
                    <th>Task</th>
                    <th>Queue</th>
                    <th>State</th>
                    <th class="num">Attempts</th>
                    <th>Run at</th>
                    <th>Finished</th>
                    <th>Last error</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="job in jobs" :key="job.id" class="clickable" @click="router.push(`/jobs/${job.id}`)">
                    <td class="num" data-label="ID">
                        <RouterLink :to="`/jobs/${job.id}`" @click.stop>#{{ job.id }}</RouterLink>
                    </td>
                    <td data-label="Task"><code>{{ job.task }}</code></td>
                    <td data-label="Queue">{{ job.queue }}</td>
                    <td data-label="State"><StateBadge :state="job.displayState" /></td>
                    <td class="num" data-label="Attempts">{{ job.attempts }}/{{ job.maxAttempts }}</td>
                    <td data-label="Run at" :title="job.runAt">{{ relativeTime(job.runAt) }}</td>
                    <td data-label="Finished" :title="job.finishedAt ?? ''">{{ relativeTime(job.finishedAt) }}</td>
                    <td class="muted wrap" data-label="Last error">{{ lastError(job) }}</td>
                </tr>
            </tbody>
        </table>
        <p v-else class="empty">No jobs match the filter.</p>
        <p v-if="nextCursor !== null" class="toolbar">
            <button @click="loadMore">Load more</button>
            <span v-if="pages > 1" class="muted">Auto-refresh is paused while older pages are loaded.</span>
        </p>
    </section>
</template>
