<script setup lang="ts">
import { onMounted } from 'vue'
import { loadMeta, meta } from './api'

onMounted(loadMeta)
</script>

<template>
    <header>
        <span class="brand">Docket</span>
        <nav>
            <RouterLink to="/">Overview</RouterLink>
            <RouterLink to="/jobs">Jobs</RouterLink>
            <RouterLink to="/schedules">Schedules</RouterLink>
            <RouterLink to="/workers">Workers</RouterLink>
        </nav>
        <span v-if="meta" class="muted">
            schema <code>{{ meta.schema }}</code> v{{ meta.schemaVersion }}
            <span v-if="meta.readOnly" class="badge state-scheduled">read-only</span>
        </span>
    </header>
    <main>
        <RouterView />
    </main>
</template>
