<!--
  One entry in a ledger's history: what it was, its date and money, and where the money went. More
  lines go in the default slot and, on the lender's ledger, an action under the amount.
-->
<script setup lang="ts">
import type { LedgerShare } from '../../shared/api'
import { calendarDate, pesos } from '../format'
import { entryName } from '../loanViews'
import EntryShares from './EntryShares.vue'

defineProps<{
  title: string
  date: string
  /** null for an entry that moves no money. */
  cashCentavos: number | null
  undone: boolean
  shares: { caption: string; shares: LedgerShare[] }[]
}>()

defineSlots<{ default?: () => unknown; action?: () => unknown }>()
</script>

<template>
  <li>
    <div class="entry-main">
      <div>
        <strong>{{ title }}</strong>
        <span v-if="undone" class="badge b-reversed">Undone</span>
        <p class="small muted">Dated {{ calendarDate(date) }}</p>
        <slot />
      </div>
      <div v-if="cashCentavos !== null" class="entry-side">
        <p class="num strong" :class="{ struck: undone }">{{ pesos(cashCentavos) }}</p>
        <slot name="action" />
      </div>
    </div>
    <details v-if="shares.length" class="alloc">
      <summary>Where it went<span class="sr">: {{ entryName(title, date, cashCentavos) }}</span></summary>
      <EntryShares :parts="shares" />
    </details>
  </li>
</template>
