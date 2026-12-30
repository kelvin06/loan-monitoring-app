<!-- How much of an entry goes to each instalment, one table per part. -->
<script setup lang="ts">
import type { LedgerShare } from '../../shared/api'
import { pesos } from '../format'

defineProps<{ parts: { caption: string; shares: LedgerShare[] }[] }>()
</script>

<template>
  <table v-for="part in parts" :key="part.caption">
    <caption class="muted">{{ part.caption }}</caption>
    <thead>
      <tr>
        <th scope="col">No.</th>
        <th scope="col" class="r">Penalty</th>
        <th scope="col" class="r">Interest</th>
        <th scope="col" class="r">Principal</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="share in part.shares" :key="share.number">
        <th scope="row" class="num">{{ share.number }}</th>
        <td class="r num">{{ pesos(share.penaltyCentavos) }}</td>
        <td class="r num">{{ pesos(share.interestCentavos) }}</td>
        <td class="r num">{{ pesos(share.principalCentavos) }}</td>
      </tr>
    </tbody>
  </table>
</template>
