<!-- A modal dialog. It is open for as long as it is mounted. The backdrop never closes it. -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'

const props = defineProps<{
  title: string
  /** Escape does nothing: while saving, or while something is on screen that cannot be shown again. */
  locked?: boolean
}>()
const emit = defineEmits<{ close: [] }>()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
let leaving = false

const focusable = () =>
  [...dialog.value!.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(
    (element) => element.tabIndex >= 0,
  )

// On the document, because a click on the backdrop can leave focus outside the dialog.
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    // Stopping the key also stops the browser's own closing, which a second Escape would force.
    event.preventDefault()
    if (!props.locked) emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const items = focusable()
  const first = items[0]
  const last = items[items.length - 1]
  if (!first) return event.preventDefault()
  const inside = dialog.value!.contains(document.activeElement) && document.activeElement !== dialog.value
  if (event.shiftKey && (!inside || document.activeElement === first)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
    event.preventDefault()
    first.focus()
  }
}

// Other ways of asking to close, such as the back gesture of a phone.
function cancel(event: Event) {
  event.preventDefault()
  if (!props.locked) emit('close')
}

// The browser may close a dialog despite the above; one that still has to be read is opened again.
function closed() {
  if (leaving) return
  if (props.locked) dialog.value?.showModal()
  else emit('close')
}

onMounted(() => {
  document.addEventListener('keydown', keydown)
  dialog.value!.showModal()
  ;(dialog.value!.querySelector<HTMLElement>('[data-autofocus]') ?? focusable()[0])?.focus()
})

onBeforeUnmount(() => {
  leaving = true
  document.removeEventListener('keydown', keydown)
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="dialog-title" @cancel="cancel" @close="closed">
    <div class="dlg">
      <h2 id="dialog-title">{{ title }}</h2>
      <slot />
    </div>
  </dialog>
</template>
