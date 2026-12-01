<script setup lang="ts">
/** The invoice as the client sees it, laid out for paper or "Save as PDF". */
import { formatCents } from '#shared/practice'
import { formatHours } from '#shared/time'

definePageMeta({ area: 'billing', layout: false })

const route = useRoute()
const { data, error } = await useFetch(() => `/api/invoices/${route.params.id}`)
if (error.value) throw createError({ statusCode: 404, statusMessage: 'Invoice not found', fatal: true })

const inv = computed(() => data.value!.invoice)
const groups = computed(() => [
  { key: 'flat_fee', title: 'Fees', lines: data.value!.lines.filter(l => l.kind === 'flat_fee') },
  { key: 'time', title: 'Professional services', lines: data.value!.lines.filter(l => l.kind === 'time') },
  { key: 'expense', title: 'Expenses', lines: data.value!.lines.filter(l => l.kind === 'expense') },
  { key: 'adjustment', title: 'Adjustments', lines: data.value!.lines.filter(l => l.kind === 'adjustment') }
].filter(g => g.lines.length))
const sum = (lines: { amountCents: number }[]) => lines.reduce((n, l) => n + l.amountCents, 0)

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeZone: 'UTC' })
const short = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeZone: 'UTC' })
const at = (d: string | null, f = day) => d ? f.format(new Date(`${d}T00:00:00Z`)) : ''

useHead({ title: () => inv.value.number ? `Invoice ${inv.value.number}` : 'Draft invoice' })
const print = () => window.print()
</script>

<template>
  <div class="min-h-screen bg-white text-black">
    <div class="print:hidden sticky top-0 flex items-center gap-3 border-b border-neutral-200 bg-neutral-50 px-6 py-3">
      <UButton icon="i-lucide-printer" label="Print or save as PDF" @click="print" />
      <span class="text-sm text-neutral-500">In the print dialog, choose "Save as PDF" to make a file to email.</span>
    </div>

    <div class="mx-auto max-w-3xl px-10 py-12 text-[13px] leading-relaxed">
      <header class="flex justify-between items-start mb-10">
        <div>
          <div class="text-2xl font-semibold tracking-tight">
            Jacover Law
          </div>
        </div>
        <div class="text-right">
          <div class="text-xl font-semibold uppercase tracking-wide">
            {{ inv.status === 'draft' ? 'Draft invoice' : 'Invoice' }}
          </div>
          <div v-if="inv.number">
            No. {{ inv.number }}
          </div>
          <div v-if="inv.status === 'void'" class="font-semibold text-red-700">
            VOID
          </div>
        </div>
      </header>

      <section class="flex justify-between mb-8">
        <div>
          <div class="text-neutral-500 uppercase text-[11px] tracking-wide">
            Bill to
          </div>
          <div class="font-medium">
            {{ data!.clientName }}
          </div>
          <div class="whitespace-pre-line">
            {{ data!.clientAddress }}
          </div>
        </div>
        <table class="h-fit">
          <tbody>
            <tr v-if="inv.issuedOn">
              <td class="pr-4 text-neutral-500">
                Date
              </td>
              <td class="text-right">
                {{ at(inv.issuedOn) }}
              </td>
            </tr>
            <tr v-if="inv.dueOn">
              <td class="pr-4 text-neutral-500">
                Due
              </td>
              <td class="text-right">
                {{ at(inv.dueOn) }}
              </td>
            </tr>
            <tr>
              <td class="pr-4 text-neutral-500">
                Matter
              </td>
              <td class="text-right">
                {{ data!.matterNumber }}
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <p class="mb-6 font-medium">
        Re: {{ data!.matterTitle }}
      </p>

      <table v-for="g in groups" :key="g.key" class="w-full mb-6 border-collapse">
        <thead>
          <tr class="border-b border-black text-left">
            <th class="py-1.5 font-semibold w-20">
              {{ g.title === 'Fees' || g.title === 'Adjustments' ? '' : 'Date' }}
            </th>
            <th class="py-1.5 font-semibold">
              {{ g.title }}
            </th>
            <th class="py-1.5 font-semibold text-right w-14">
              {{ g.key === 'time' ? 'Hours' : '' }}
            </th>
            <th class="py-1.5 font-semibold text-right w-20">
              {{ g.key === 'time' ? 'Rate' : '' }}
            </th>
            <th class="py-1.5 font-semibold text-right w-24">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="l in g.lines" :key="l.id" class="border-b border-neutral-200 align-top break-inside-avoid">
            <td class="py-1.5 pr-2 whitespace-nowrap">
              {{ at(l.date, short) }}
            </td>
            <td class="py-1.5 pr-3 whitespace-pre-line">
              {{ l.description }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ l.minutes ? formatHours(l.minutes) : '' }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ l.kind === 'time' && l.rateCents != null ? formatCents(l.rateCents) : '' }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ formatCents(l.amountCents) }}
            </td>
          </tr>
          <tr v-if="groups.length > 1">
            <td colspan="4" class="py-1.5 text-right text-neutral-500">
              {{ g.title }} total
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ formatCents(sum(g.lines)) }}
            </td>
          </tr>
        </tbody>
      </table>

      <table class="ml-auto w-64 break-inside-avoid">
        <tbody>
          <tr v-if="inv.discountCents">
            <td class="py-0.5">
              Subtotal
            </td>
            <td class="py-0.5 text-right tabular-nums">
              {{ formatCents(inv.subtotalCents) }}
            </td>
          </tr>
          <tr v-if="inv.discountCents">
            <td class="py-0.5">
              {{ inv.discountNote || 'Discount' }}
            </td>
            <td class="py-0.5 text-right tabular-nums">
              −{{ formatCents(inv.discountCents) }}
            </td>
          </tr>
          <tr class="font-semibold">
            <td class="py-0.5">
              Total
            </td>
            <td class="py-0.5 text-right tabular-nums">
              {{ formatCents(inv.totalCents) }}
            </td>
          </tr>
          <tr v-if="inv.paidCents">
            <td class="py-0.5">
              Payments received
            </td>
            <td class="py-0.5 text-right tabular-nums">
              −{{ formatCents(inv.paidCents) }}
            </td>
          </tr>
          <tr class="font-semibold border-t border-black text-[15px]">
            <td class="pt-1.5">
              Balance due
            </td>
            <td class="pt-1.5 text-right tabular-nums">
              {{ formatCents(inv.status === 'void' ? 0 : inv.totalCents - inv.paidCents) }}
            </td>
          </tr>
        </tbody>
      </table>

      <p v-if="inv.notes" class="mt-10 whitespace-pre-line">
        {{ inv.notes }}
      </p>
    </div>
  </div>
</template>
