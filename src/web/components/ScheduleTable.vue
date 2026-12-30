<!-- A schedule as agreed: what each instalment is, without payments. The figures are the Worker's. -->
<script setup lang="ts">
import type { ScheduleRow } from '../../shared/api'
import { calendarDate, pesos } from '../format'
import InstalmentItem from './InstalmentItem.vue'

defineProps<{
  rows: ScheduleRow[]
  principalCentavos: number
  interestCentavos: number
  totalCentavos: number
}>()
</script>

<template>
  <div class="panel sched-wide">
    <table class="figures">
      <caption class="sr">Payment schedule</caption>
      <thead>
        <tr>
          <th scope="col">No.</th>
          <th scope="col">Due date</th>
          <th scope="col" class="r">Principal</th>
          <th scope="col" class="r">Interest</th>
          <th scope="col" class="r">Instalment</th>
          <th scope="col" class="r">Principal balance</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.number">
          <th scope="row" class="num">{{ row.number }}</th>
          <td class="nowrap">{{ calendarDate(row.dueDate) }}</td>
          <td class="r num">{{ pesos(row.principalCentavos) }}</td>
          <td class="r num">{{ pesos(row.interestCentavos) }}</td>
          <td class="r num">{{ pesos(row.totalCentavos) }}</td>
          <td class="r num">{{ pesos(row.balanceCentavos) }}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" colspan="2">Total</th>
          <td class="r num">{{ pesos(principalCentavos) }}</td>
          <td class="r num">{{ pesos(interestCentavos) }}</td>
          <td class="r num">{{ pesos(totalCentavos) }}</td>
          <td></td>
        </tr>
      </tfoot>
    </table>
  </div>
  <div class="panel sched-narrow">
    <ul class="rows inst-list" aria-label="Payment schedule">
      <InstalmentItem
        v-for="row in rows"
        :key="row.number"
        :number="row.number"
        :due-date="row.dueDate"
        :amount-centavos="row.totalCentavos"
        amount-label="Instalment"
        :parts="[
          ['Principal', row.principalCentavos],
          ['Interest', row.interestCentavos],
          ['Principal balance', row.balanceCentavos],
        ]"
      />
    </ul>
    <div class="inst-foot">
      <span>Total to pay</span>
      <span class="num">{{ pesos(totalCentavos) }}</span>
    </div>
  </div>
</template>
