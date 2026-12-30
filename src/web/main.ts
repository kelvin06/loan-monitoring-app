import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { session } from './session'
import './styles.css'

// Mounted at once: the frame says it is loading while the Worker is asked who is signed in.
createApp(App).use(router).mount('#app')

// A page brought back by Back or Forward from the browser's cache still shows whoever was signed in
// when it was left, so it is blanked and loaded again.
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return
  session.status = 'loading'
  location.reload()
})
