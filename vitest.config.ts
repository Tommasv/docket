import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
    plugins: [vue()],
    test: {
        testTimeout: 30000,
        hookTimeout: 30000,
        projects: [
            {
                extends: true,
                test: {
                    name: 'server',
                    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
                    environment: 'node',
                },
            },
            {
                extends: true,
                test: {
                    name: 'ui',
                    include: ['test/ui/**/*.test.ts'],
                    environment: 'happy-dom',
                },
            },
        ],
    },
})
