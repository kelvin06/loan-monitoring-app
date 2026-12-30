<!-- A note when the loan cannot be calculated or is fully paid. -->
<script setup lang="ts">
import type { LoanLedgerResponse } from '../../shared/api'

defineProps<{ figures: LoanLedgerResponse['figures'] }>()
</script>

<template>
  <div v-if="!figures" class="note warn">
    <p class="strong">Figures unavailable</p>
    <p>
      What is owed on this loan cannot be calculated. It does not mean nothing is owed. The terms and schedule below are
      as saved.
    </p>
  </div>
  <div v-else-if="figures.status === 'fully_paid'" class="note ok">
    <p><strong>Fully paid.</strong> Nothing more is owed on this loan.</p>
  </div>
</template>
