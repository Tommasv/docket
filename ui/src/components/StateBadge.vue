<script setup lang="ts">
import type { DisplayState } from '../api'

defineProps<{
    state: DisplayState
}>()
</script>

<template>
    <span class="badge" :class="`state-${state}`">{{ state }}</span>
</template>
