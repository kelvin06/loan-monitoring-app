<!-- A modal dialog. It is open for as long as it is mounted. The backdrop never closes it. -->
<script lang="ts">
// The open dialogs in the order they opened. A question can open on top of another dialog, and only
// the top one may answer the keys.
const stack: HTMLDialogElement[] = []
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, useId, useTemplateRef } from 'vue'

const props = defineProps<{
  title: string
  /** Escape does nothing: while saving, or while something is on screen that cannot be shown again. */
  locked?: boolean
}>()
const emit = defineEmits<{ close: [] }>()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const titleId = useId()
let leaving = false

const focusable = () =>
  [...dialog.value!.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(
    (element) => element.tabIndex >= 0,
  )

// On the document, because a click on the backdrop can leave focus outside the dialog.
function keydown(event: KeyboardEvent) {
  if (stack[stack.length - 1] !== dialog.value) return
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
  stack.push(dialog.value!)
  ;(dialog.value!.querySelector<HTMLElement>('[data-autofocus]') ?? focusable()[0])?.focus()
})

onBeforeUnmount(() => {
  leaving = true
  stack.splice(stack.indexOf(dialog.value!), 1)
  document.removeEventListener('keydown', keydown)
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" :aria-labelledby="titleId" @cancel="cancel" @close="closed">
    <div class="dlg">
      <h2 :id="titleId">{{ title }}</h2>
      <slot />
    </div>
  </dialog>
</template>
