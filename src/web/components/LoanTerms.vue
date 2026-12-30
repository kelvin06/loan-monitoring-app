<!-- A loan's terms and fees as saved. Rows that come before the amounts go in the slot. -->
<script setup lang="ts">
import type { MyLoanLedgerResponse } from '../../shared/api'
import { calendarDate, percent, pesos } from '../format'
import { rateText, scheduleText } from '../loanViews'

defineProps<{ loan: MyLoanLedgerResponse['loan'] }>()
</script>

<template>
  <section aria-labelledby="terms-title">
    <div class="section-head"><h2 id="terms-title">Loan terms</h2></div>
    <div class="panel panel-pad">
      <dl class="kv flush">
        <slot />
        <dt>Loan amount</dt>
        <dd class="num">{{ pesos(loan.loanAmountCentavos) }}</dd>
        <dt>Down payment</dt>
        <dd class="num">{{ pesos(loan.downPaymentCentavos) }}</dd>
        <dt>Principal</dt>
        <dd class="num">{{ pesos(loan.principalCentavos) }}</dd>
        <dt>Rate per month</dt>
        <dd>{{ rateText(loan.rateBp, loan.method) }}</dd>
        <dt>Schedule</dt>
        <dd>{{ scheduleText(loan.scheduleType, loan.dueDays, loan.termMonths) }}</dd>
        <dt>Release date</dt>
        <dd>{{ calendarDate(loan.releaseDate) }}</dd>
        <dt>First due</dt>
        <dd>{{ calendarDate(loan.firstDueDate) }}</dd>
        <dt>Late penalty</dt>
        <dd class="num">{{ percent(loan.penaltyBp) }}</dd>
        <dt>Grace days</dt>
        <dd class="num">{{ loan.graceDays }}</dd>
        <dt>Total interest</dt>
        <dd class="num">{{ pesos(loan.totalInterestCentavos) }}</dd>
        <template v-for="fee in loan.fees" :key="fee.name">
          <dt class="break">{{ fee.name }}</dt>
          <dd class="num">{{ pesos(fee.amountCentavos) }}</dd>
        </template>
        <template v-if="!loan.fees.length">
          <dt>Fees</dt>
          <dd>None</dd>
        </template>
        <dt>Money released</dt>
        <dd class="num">{{ pesos(loan.moneyReleasedCentavos) }}</dd>
      </dl>
      <p class="small muted terms-note">Terms are fixed once a loan is saved.</p>
    </div>
  </section>
</template>
