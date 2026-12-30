<!-- One instalment in the narrow layout: date and amount, with the rest behind a button. The slot stays in view. -->
<script setup lang="ts">
import { ref, useId } from 'vue'
import { calendarDate, pesos } from '../format'

defineProps<{
  number: number
  dueDate: string
  amountCentavos: number
  /** What the amount at the top is, read out before it. */
  amountLabel: string
  badge?: { text: string; style: string }
  /** The rest of the figures. */
  parts: [label: string, centavos: number][]
}>()

const open = ref(false)
const id = useId()
</script>

<template>
  <li>
    <button type="button" class="inst-btn" :aria-expanded="open" :aria-controls="id" @click="open = !open">
      <span>{{ number }}. {{ calendarDate(dueDate) }}</span>
      <span class="amt num"><span class="sr">{{ amountLabel }} </span>{{ pesos(amountCentavos) }}</span>
      <svg class="chev" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span v-if="badge" class="st"><span class="badge" :class="badge.style">{{ badge.text }}</span></span>
    </button>
    <div v-show="open" :id="id" class="inst-body">
      <dl class="kv">
        <template v-for="[label, centavos] in parts" :key="label">
          <dt>{{ label }}</dt>
          <dd class="num">{{ pesos(centavos) }}</dd>
        </template>
      </dl>
    </div>
    <slot />
  </li>
</template>
