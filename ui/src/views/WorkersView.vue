<script setup lang="ts">
import { ref } from 'vue'
import { api, usePolling, type WorkerInfo } from '../api'
import { absoluteTime, relativeTime } from '../format'

const workers = ref<WorkerInfo[]>([])

const { error } = usePolling(async () => {
    workers.value = await api<WorkerInfo[]>('/api/workers')
})
</script>

<template>
    <h1>Workers</h1>
    <p v-if="error" class="error">{{ error }}</p>

    <section class="panel">
        <table v-if="workers.length > 0" class="stack">
            <thead>
                <tr>
                    <th>ID</th>
                    <th>Queues</th>
                    <th>Tasks</th>
                    <th class="num">Running</th>
                    <th>Started</th>
                    <th>Last heartbeat</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="worker in workers" :key="worker.id">
                    <td class="wrap" data-label="ID"><code>{{ worker.id }}</code></td>
                    <td class="wrap" data-label="Queues">{{ worker.queues.join(', ') }}</td>
                    <td class="wrap" data-label="Tasks"><code>{{ worker.tasks?.join(', ') ?? 'any' }}</code></td>
                    <td class="num" data-label="Running">{{ worker.running }}/{{ worker.concurrency }}</td>
                    <td data-label="Started" :title="absoluteTime(worker.startedAt)">
                        {{ relativeTime(worker.startedAt) }}
                    </td>
                    <td data-label="Last heartbeat" :title="absoluteTime(worker.lastSeenAt)">
                        {{ relativeTime(worker.lastSeenAt) }}
                    </td>
                </tr>
            </tbody>
        </table>
        <p v-else class="empty">No workers are running.</p>
    </section>
</template>
