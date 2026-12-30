<!-- A labelled input with its hint and error. Other attributes go to the input. -->
<script setup lang="ts">
import { computed } from 'vue'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  id: string
  label: string
  type?: 'text' | 'email' | 'password'
  hint?: string
  error?: string
  optional?: boolean
}>()

const model = defineModel<string>({ required: true })

const describedBy = computed(
  () => [props.hint && `${props.id}-hint`, props.error && `${props.id}-error`].filter(Boolean).join(' ') || undefined,
)
</script>

<template>
  <div class="field" :class="{ invalid: error }">
    <label :for="id">{{ label }} <span v-if="optional" class="opt">(optional)</span></label>
    <div class="control">
      <input
        v-bind="$attrs"
        :id="id"
        v-model="model"
        :name="id"
        :type="type ?? 'text'"
        :aria-required="!optional"
        :aria-invalid="error ? true : undefined"
        :aria-describedby="describedBy"
      />
    </div>
    <p v-if="hint" :id="`${id}-hint`" class="hint">{{ hint }}</p>
    <p v-if="error" :id="`${id}-error`" class="error">{{ error }}</p>
  </div>
</template>
