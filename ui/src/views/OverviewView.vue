<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, usePolling, type DisplayState, type Overview } from '../api'
import { relativeTime } from '../format'

const overview = ref<Overview | null>(null)
const columns: DisplayState[] = ['available', 'scheduled', 'retrying', 'running', 'completed', 'dead', 'cancelled']

const { error } = usePolling(async () => {
    overview.value = await api<Overview>('/api/overview')
})

const totals = computed(() => {
    const result: Record<string, number> = {}

    for (const column of columns) {
        result[column] = overview.value?.queues.reduce((sum, queue) => sum + queue[column], 0) ?? 0
    }

    return result
})

const minutes = computed(() => {
    const byMinute = new Map((overview.value?.throughput ?? []).map((point) => [
        new Date(point.minute).getTime(),
        point,
    ]))
    const now = new Date()
    now.setSeconds(0, 0)
    const result = []

    for (let index = 59; index >= 0; index--) {
        const time = now.getTime() - index * 60_000
        const point = byMinute.get(time)
        result.push({
            time,
            completed: point?.completed ?? 0,
            dead: point?.dead ?? 0,
        })
    }

    return result
})

const peak = computed(() => Math.max(1, ...minutes.value.map((minute) => minute.completed + minute.dead)))
const finishedLastHour = computed(() => minutes.value.reduce((sum, minute) => sum + minute.completed, 0))
const deadLastHour = computed(() => minutes.value.reduce((sum, minute) => sum + minute.dead, 0))

const minuteTitle = (minute: {
    time: number
    completed: number
    dead: number
}): string => {
    return `${new Date(minute.time).toLocaleTimeString()}: ${minute.completed} completed, ${minute.dead} dead`
}
</script>

<template>
    <h1>Overview</h1>
    <p v-if="error" class="error">{{ error }}</p>

    <section class="panel">
        <h2>Queues</h2>
        <table v-if="overview && overview.queues.length > 0" class="sticky-first">
            <thead>
                <tr>
                    <th>Queue</th>
                    <th v-for="column in columns" :key="column" class="num">{{ column }}</th>
                    <th>Oldest waiting</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="queue in overview.queues" :key="queue.queue">
                    <td>
                        <RouterLink :to="{ path: '/jobs', query: { queue: queue.queue } }">
                            {{ queue.queue }}
                        </RouterLink>
                    </td>
                    <td v-for="column in columns" :key="column" class="num">
                        <RouterLink
                            class="count"
                            :class="queue[column] === 0 ? 'zero' : `state-${column}`"
                            :to="{ path: '/jobs', query: { queue: queue.queue, state: column } }"
                        >
                            {{ queue[column] }}
                        </RouterLink>
                    </td>
                    <td>{{ queue.oldestAvailableAt ? relativeTime(queue.oldestAvailableAt) : '–' }}</td>
                </tr>
                <tr v-if="overview.queues.length > 1">
                    <td><strong>All</strong></td>
                    <td v-for="column in columns" :key="column" class="num">
                        <strong>{{ totals[column] }}</strong>
                    </td>
                    <td />
                </tr>
            </tbody>
        </table>
        <p v-else class="empty">No jobs yet. Enqueue one with <code>docket enqueue my-task '{}'</code>.</p>
    </section>

    <section class="panel">
        <h2>Finished in the last 60 minutes</h2>
        <div class="chart" role="img" :aria-label="`${finishedLastHour} completed and ${deadLastHour} dead jobs`">
            <div
                v-for="minute in minutes"
                :key="minute.time"
                class="bar"
                :title="minuteTitle(minute)"
            >
                <span class="completed" :style="{ height: `${(minute.completed / peak) * 100}%` }" />
                <span class="dead" :style="{ height: `${(minute.dead / peak) * 100}%` }" />
            </div>
        </div>
        <div class="legend">
            <span><i class="completed" style="background: var(--ok)" />{{ finishedLastHour }} completed</span>
            <span><i class="dead" style="background: var(--bad)" />{{ deadLastHour }} dead</span>
        </div>
    </section>
</template>
