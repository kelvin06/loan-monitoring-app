<!-- Total owed, next due and overdue, on the lender's ledger and the borrower's. -->
<script setup lang="ts">
import type { LoanLedgerResponse } from '../../shared/api'
import { calendarDate, pesos } from '../format'

defineProps<{ owing: NonNullable<LoanLedgerResponse['figures']>; asOf: string }>()
</script>

<template>
  <div>
    <dl class="summary">
      <div>
        <dt>Total owed</dt>
        <dd class="big num">{{ pesos(owing.totalOwedCentavos) }}</dd>
      </div>
      <div>
        <dt>Next due</dt>
        <template v-if="owing.nextDue">
          <dd class="mid num">{{ pesos(owing.nextDue.amountCentavos) }}</dd>
          <dd class="small muted">
            {{ calendarDate(owing.nextDue.dueDate) }}{{ owing.nextDue.dueDate === asOf ? ' (today)' : '' }}
          </dd>
          <!-- Something to do about what is next. -->
          <slot />
        </template>
        <dd v-else class="mid">Nothing due</dd>
      </div>
      <div>
        <dt>Overdue</dt>
        <dd class="mid num" :class="{ 'is-over': owing.overdueCentavos > 0 }">{{ pesos(owing.overdueCentavos) }}</dd>
      </div>
    </dl>
    <p class="table-notes small muted">As of {{ calendarDate(asOf) }} in Manila.</p>
  </div>
</template>
