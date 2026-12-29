import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import './styles.css'

const app = createApp(App).use(router)

// Wait for the first route so the page is never drawn empty.
void router.isReady().then(() => app.mount('#app'))
