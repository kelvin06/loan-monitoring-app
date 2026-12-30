<!--
  On the oldest unpaid instalment only: "Mark as paid", or an amount received. Both lead to the
  figures, which are confirmed before anything is recorded.
-->
<script setup lang="ts">
import { nextTick, useId, useTemplateRef } from 'vue'

const props = defineProps<{
  number: number
  /** What is wrong with the typed amount, or ''. */
  error: string
}>()
const amount = defineModel<string>({ required: true })
const emit = defineEmits<{
  mark: [event: Event]
  review: [event: Event]
}>()

const id = useId()
const input = useTemplateRef<HTMLInputElement>('input')

async function review(event: Event) {
  emit('review', event)
  await nextTick()
  if (props.error) input.value?.focus()
}
</script>

<template>
  <div class="pay" role="group" :aria-label="`Pay instalment ${number}`" tabindex="-1">
    <button type="button" class="btn primary pay-mark" @click="emit('mark', $event)">
      Mark as paid<span class="sr">, instalment {{ number }}</span>
    </button>
    <form class="pay-amount" novalidate @submit.prevent="review">
      <label :for="id">Or another amount in pesos</label>
      <div class="pay-row-input">
        <div class="control money-in" :class="{ bad: error }">
          <span class="unit pre" aria-hidden="true">₱</span>
          <input
            :id="id"
            ref="input"
            v-model="amount"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            :aria-invalid="error ? true : undefined"
            :aria-describedby="error ? `${id}-error` : undefined"
          />
        </div>
        <button type="submit" class="btn">Review amount</button>
      </div>
      <p v-if="error" :id="`${id}-error`" class="error">{{ error }}</p>
    </form>
  </div>
</template>
