<!--
  A loan's schedule: what is unpaid on each instalment or, when nothing can be said to be owed
  (cancelled, or not calculable), the schedule as agreed. It offers no action of its own: a page that
  has one for the next row gives it in the `pay` slot.
-->
<script setup lang="ts">
import type { LedgerInstalment, LoanLedgerResponse } from '../../shared/api'
import { calendarDate, pesos } from '../format'
import { INSTALMENT_BADGES } from '../loanViews'
import InstalmentItem from './InstalmentItem.vue'
import ScheduleTable from './ScheduleTable.vue'

defineProps<{
  instalments: LedgerInstalment[]
  principalCentavos: number
  totalInterestCentavos: number
  /** null when the loan is cancelled or cannot be calculated. */
  owing: LoanLedgerResponse['figures']
  asOf: string
  cancelled: boolean
  /** The row the `pay` slot goes under. */
  payNumber?: number | null
}>()

defineSlots<{ pay?: (props: { number: number }) => unknown }>()
</script>

<template>
  <section aria-labelledby="schedule-title">
    <div class="section-head"><h2 id="schedule-title">Schedule</h2></div>
    <template v-if="owing">
      <div class="panel ledger-wide">
        <table class="figures">
          <caption class="sr">Schedule with unpaid amounts, as of {{ calendarDate(asOf) }}</caption>
          <thead>
            <tr>
              <th scope="col">No.</th>
              <th scope="col">Due date</th>
              <th scope="col" class="r">Instalment</th>
              <th scope="col" class="r">Unpaid penalty</th>
              <th scope="col" class="r">Unpaid interest</th>
              <th scope="col" class="r">Unpaid principal</th>
              <th scope="col" class="r">Unpaid total</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in instalments" :key="row.number">
              <tr :class="{ 'is-next': row.number === payNumber }">
                <th scope="row" class="num">{{ row.number }}</th>
                <td class="nowrap">{{ calendarDate(row.dueDate) }}</td>
                <td class="r num muted">{{ pesos(row.totalCentavos) }}</td>
                <template v-if="row.state">
                  <td class="r num">
                    {{ pesos(row.state.unpaidPenaltyCentavos) }}
                    <span v-if="row.state.penaltyCentavos !== row.state.unpaidPenaltyCentavos" class="small muted block">
                      {{ pesos(row.state.penaltyCentavos) }} charged
                    </span>
                  </td>
                  <td class="r num">{{ pesos(row.state.unpaidInterestCentavos) }}</td>
                  <td class="r num">{{ pesos(row.state.unpaidPrincipalCentavos) }}</td>
                  <td class="r num strong">{{ pesos(row.state.unpaidCentavos) }}</td>
                  <td>
                    <span v-if="row.state.status" class="badge" :class="INSTALMENT_BADGES[row.state.status].style">
                      {{ INSTALMENT_BADGES[row.state.status].text }}
                    </span>
                  </td>
                </template>
              </tr>
              <tr v-if="row.number === payNumber" class="pay-tr">
                <td colspan="8"><slot name="pay" :number="row.number" /></td>
              </tr>
            </template>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colspan="3">Total owed</th>
              <td class="r num">{{ pesos(owing.unpaidPenaltyCentavos) }}</td>
              <td class="r num">{{ pesos(owing.unpaidInterestCentavos) }}</td>
              <td class="r num">{{ pesos(owing.unpaidPrincipalCentavos) }}</td>
              <td class="r num">{{ pesos(owing.totalOwedCentavos) }}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div class="panel ledger-narrow">
        <ul class="rows inst-list" aria-label="Schedule with unpaid amounts">
          <InstalmentItem
            v-for="row in instalments"
            :key="row.number"
            :number="row.number"
            :due-date="row.dueDate"
            :amount-centavos="row.state?.unpaidCentavos ?? row.totalCentavos"
            amount-label="Unpaid"
            :badge="row.state?.status ? INSTALMENT_BADGES[row.state.status] : undefined"
            :parts="[
              ['Unpaid penalty', row.state?.unpaidPenaltyCentavos ?? 0],
              ['Unpaid interest', row.state?.unpaidInterestCentavos ?? 0],
              ['Unpaid principal', row.state?.unpaidPrincipalCentavos ?? 0],
              ['Scheduled instalment', row.totalCentavos],
              ['Penalty charged', row.state?.penaltyCentavos ?? 0],
            ]"
          >
            <slot v-if="row.number === payNumber" name="pay" :number="row.number" />
          </InstalmentItem>
        </ul>
        <div class="inst-foot">
          <span>Total owed</span>
          <span class="num">{{ pesos(owing.totalOwedCentavos) }}</span>
        </div>
      </div>
    </template>
    <template v-else>
      <ScheduleTable
        :rows="instalments"
        :principal-centavos="principalCentavos"
        :interest-centavos="totalInterestCentavos"
        :total-centavos="principalCentavos + totalInterestCentavos"
      />
      <p v-if="cancelled" class="table-notes small muted">The schedule is kept for reference. It is not owed.</p>
    </template>
  </section>
</template>
