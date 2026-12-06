import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import JobsView from './views/JobsView.vue'
import JobView from './views/JobView.vue'
import OverviewView from './views/OverviewView.vue'
import SchedulesView from './views/SchedulesView.vue'
import WorkersView from './views/WorkersView.vue'
import './style.css'

const router = createRouter({
    history: createWebHistory(),
    routes: [
        {
            path: '/',
            component: OverviewView,
        },
        {
            path: '/jobs',
            component: JobsView,
        },
        {
            path: '/jobs/:id',
            component: JobView,
        },
        {
            path: '/schedules',
            component: SchedulesView,
        },
        {
            path: '/workers',
            component: WorkersView,
        },
    ],
})

createApp(App).use(router).mount('#app')
