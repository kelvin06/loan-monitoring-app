<script setup lang="ts">
import type { Borrower } from '../../shared/api'
import AppDialog from './AppDialog.vue'
import BorrowerForm from './BorrowerForm.vue'

defineProps<{ borrower: Borrower }>()
const emit = defineEmits<{ close: []; unsure: []; saved: [borrower: Borrower] }>()
/** True while the changes are on their way. */
const busy = defineModel<boolean>('busy', { default: false })
/** True while the fields differ from what is stored. */
const changed = defineModel<boolean>('changed', { default: false })

function close() {
  if (!busy.value) emit('close')
}
</script>

<template>
  <AppDialog title="Edit borrower" :locked="busy" @close="close">
    <BorrowerForm
      v-model:busy="busy"
      v-model:changed="changed"
      :borrower="borrower"
      @cancel="close"
      @unsure="emit('unsure')"
      @saved="emit('saved', $event)"
    />
  </AppDialog>
</template>
