import { describe, expect, it } from 'vitest'
import { createApp, h } from 'vue'
import StateBadge from '../../ui/src/components/StateBadge.vue'

describe('StateBadge', () => {
    it('renders the state with its colour class', () => {
        const root = document.createElement('div')
        const app = createApp({
            render: () => h(StateBadge, {
                state: 'retrying',
            }),
        })

        app.mount(root)
        const badge = root.firstElementChild

        expect(badge?.textContent).toBe('retrying')
        expect([...badge?.classList ?? []]).toEqual(['badge', 'state-retrying'])
        app.unmount()
    })
})
