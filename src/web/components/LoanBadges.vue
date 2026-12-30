<!-- A loan's status, with Overdue when part of it is late. Nothing when it cannot be calculated. -->
<script setup lang="ts">
import type { BorrowerLoan } from '../../shared/api'
import { loanBadges } from '../borrowerList'

defineProps<{ figures: BorrowerLoan['figures'] }>()
</script>

<template>
  <span class="badges">
    <span v-for="badge in loanBadges(figures)" :key="badge.text" class="badge" :class="badge.style">{{ badge.text }}</span>
  </span>
</template>
