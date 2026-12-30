<!-- The question before leaving a form with unsaved changes (askBeforeLeaving in leaveGuard.ts). -->
<script setup lang="ts">
import { nextTick } from 'vue'
import AppDialog from './AppDialog.vue'

const emit = defineEmits<{ keep: []; discard: [] }>()

// Where focus was when the question came up: noted before the dialog is drawn and takes it.
const asker = document.activeElement as HTMLElement | null

async function keep() {
  emit('keep')
  await nextTick()
  if (asker?.isConnected && asker !== document.body) asker.focus()
  else document.querySelector('h1')?.focus()
}
</script>

<template>
  <AppDialog title="Discard changes?" @close="keep">
    <p><slot /></p>
    <div class="form-actions end">
      <button type="button" class="btn" data-autofocus @click="keep">Keep editing</button>
      <button type="button" class="btn danger" @click="emit('discard')">Discard changes</button>
    </div>
  </AppDialog>
</template>
