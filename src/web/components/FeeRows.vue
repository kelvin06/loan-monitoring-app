<!-- Up to 10 named fees, one row each: on the settings and on a new loan. -->
<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { FEES_MAX } from '../../shared/settings'
import { feeRow, type FeeErrors, type FeeRow } from '../settingsForm'

const props = defineProps<{ errors: { list?: string; fees: FeeErrors }; saving?: boolean }>()
const rows = defineModel<FeeRow[]>('rows', { required: true })
/** A row was added or removed, so errors about the fees are out of date. */
const emit = defineEmits<{ changed: [] }>()

const root = useTemplateRef<HTMLElement>('root')
const full = computed(() => rows.value.length >= FEES_MAX)

async function focusOn(selector: string) {
  await nextTick()
  root.value?.querySelector<HTMLElement>(selector)?.focus()
}

function add() {
  if (props.saving || full.value) return
  const row = feeRow()
  rows.value = [...rows.value, row]
  emit('changed')
  void focusOn(`#fee-name-${row.key}`)
}

function remove(index: number) {
  if (props.saving) return
  rows.value = rows.value.filter((_, at) => at !== index)
  emit('changed')
  void focusOn('#add-fee')
}
</script>

<template>
  <div ref="root">
    <p v-if="!rows.length" class="muted form-note">No fees.</p>
    <div v-for="(fee, index) in rows" :key="fee.key" class="fee-row">
      <div :class="{ invalid: errors.fees[fee.key]?.name }">
        <label class="fee-lab" :for="`fee-name-${fee.key}`">Name</label>
        <div class="control">
          <input
            :id="`fee-name-${fee.key}`"
            v-model="fee.name"
            :aria-label="`Fee ${index + 1} name`"
            aria-required="true"
            :aria-invalid="errors.fees[fee.key]?.name ? true : undefined"
            :aria-describedby="errors.fees[fee.key]?.name ? `fee-name-${fee.key}-error` : undefined"
            autocomplete="off"
            :readonly="saving"
          />
        </div>
      </div>
      <div>
        <label class="fee-lab" :for="`fee-kind-${fee.key}`">Type</label>
        <div class="control">
          <select :id="`fee-kind-${fee.key}`" v-model="fee.kind" :aria-label="`Fee ${index + 1} type`" :disabled="saving">
            <option value="fixed">Fixed (₱)</option>
            <option value="percent">% of principal</option>
          </select>
        </div>
      </div>
      <div :class="{ invalid: errors.fees[fee.key]?.value }">
        <label class="fee-lab" :for="`fee-value-${fee.key}`">Amount or %</label>
        <div class="control money-in">
          <input
            :id="`fee-value-${fee.key}`"
            v-model="fee.value"
            :aria-label="`Fee ${index + 1} amount or %`"
            aria-required="true"
            :aria-invalid="errors.fees[fee.key]?.value ? true : undefined"
            :aria-describedby="errors.fees[fee.key]?.value ? `fee-value-${fee.key}-error` : undefined"
            inputmode="decimal"
            autocomplete="off"
            :readonly="saving"
          />
        </div>
      </div>
      <button type="button" class="btn small" :aria-disabled="saving" @click="remove(index)">
        Remove<span class="sr"> fee {{ index + 1 }}</span>
      </button>
      <div v-if="errors.fees[fee.key]" class="fee-errors">
        <p v-if="errors.fees[fee.key]?.name" :id="`fee-name-${fee.key}-error`" class="error">
          {{ errors.fees[fee.key]?.name }}
        </p>
        <p v-if="errors.fees[fee.key]?.value" :id="`fee-value-${fee.key}-error`" class="error">
          {{ errors.fees[fee.key]?.value }}
        </p>
      </div>
    </div>
    <p v-if="errors.list" class="error form-note" role="alert" tabindex="-1" data-problem>{{ errors.list }}</p>
    <button id="add-fee" type="button" class="btn small" :disabled="full" :aria-disabled="saving" @click="add">
      Add fee
    </button>
    <p class="hint">Up to {{ FEES_MAX }} fees.</p>
  </div>
</template>
