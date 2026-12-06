<script setup lang="ts">
import { ref } from 'vue'
import { api, meta, send, usePolling, type Schedule } from '../api'
import { absoluteTime, formatJson, relativeTime } from '../format'

const schedules = ref<Schedule[]>([])

const { error, refresh } = usePolling(async () => {
    schedules.value = await api<Schedule[]>('/api/schedules')
})

const toggle = async (schedule: Schedule): Promise<void> => {
    try {
        await send(`/api/schedules/${encodeURIComponent(schedule.name)}`, 'POST', {
            enabled: ! schedule.enabled,
        })
        await refresh()
    } catch (failure) {
        error.value = failure instanceof Error ? failure.message : String(failure)
    }
}
</script>

<template>
    <h1>Schedules</h1>
    <p v-if="error" class="error">{{ error }}</p>

    <section class="panel">
        <table v-if="schedules.length > 0" class="stack">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>Cron</th>
                    <th>Task</th>
                    <th>Queue</th>
                    <th>Payload</th>
                    <th>Next run</th>
                    <th>Last run</th>
                    <th>Enabled</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="schedule in schedules" :key="schedule.name">
                    <td data-label="Name">{{ schedule.name }}</td>
                    <td data-label="Cron">
                        <span>
                            <code>{{ schedule.cron }}</code>
                            <span class="muted sub">{{ schedule.timezone }}</span>
                        </span>
                    </td>
                    <td data-label="Task"><code>{{ schedule.task }}</code></td>
                    <td data-label="Queue">{{ schedule.queue }}</td>
                    <td class="wrap" data-label="Payload"><code>{{ formatJson(schedule.payload) }}</code></td>
                    <td data-label="Next run" :title="absoluteTime(schedule.nextRunAt)">
                        {{ schedule.enabled ? relativeTime(schedule.nextRunAt) : '–' }}
                    </td>
                    <td data-label="Last run" :title="absoluteTime(schedule.lastRunAt)">
                        {{ relativeTime(schedule.lastRunAt) }}
                    </td>
                    <td data-label="Enabled">
                        <button v-if="meta && ! meta.readOnly" @click="toggle(schedule)">
                            {{ schedule.enabled ? 'Disable' : 'Enable' }}
                        </button>
                        <span v-else>{{ schedule.enabled ? 'yes' : 'no' }}</span>
                    </td>
                </tr>
            </tbody>
        </table>
        <p v-else class="empty">No schedules. Workers register them from the <code>schedules</code> option.</p>
    </section>
</template>
