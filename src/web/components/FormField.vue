<!-- A labelled input with its hint and error. Other attributes go to the input. -->
<script setup lang="ts">
import { computed } from 'vue'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  id: string
  label: string
  type?: 'text' | 'email' | 'password' | 'tel' | 'search'
  hint?: string
  error?: string
  /** Shown after the label, for a field that not everyone fills. It is not announced as required. */
  note?: string
  /** The unit, shown after the input. It is not read out, so the label or hint has to say it too. */
  unit?: string
}>()

const model = defineModel<string>({ required: true })

const describedBy = computed(
  () => [props.hint && `${props.id}-hint`, props.error && `${props.id}-error`].filter(Boolean).join(' ') || undefined,
)
</script>

<template>
  <div class="field" :class="{ invalid: error }">
    <label :for="id">{{ label }} <span v-if="note" class="opt">({{ note }})</span></label>
    <div class="control">
      <input
        v-bind="$attrs"
        :id="id"
        v-model="model"
        :name="id"
        :type="type ?? 'text'"
        :aria-required="!note"
        :aria-invalid="error ? true : undefined"
        :aria-describedby="describedBy"
      />
      <span v-if="unit" class="unit" aria-hidden="true">{{ unit }}</span>
    </div>
    <p v-if="hint" :id="`${id}-hint`" class="hint">{{ hint }}</p>
    <p v-if="error" :id="`${id}-error`" class="error">{{ error }}</p>
  </div>
</template>
