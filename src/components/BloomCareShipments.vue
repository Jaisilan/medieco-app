<template>
  <section aria-labelledby="bloomcare-shipments-title">
    <h2 id="bloomcare-shipments-title">Monthly shipments</h2>
    <p v-if="loading" role="status">Loading shipments…</p>
    <p v-else-if="loadError" role="alert">{{ loadError }}</p>
    <template v-else-if="shipments.length">
      <p>{{ deliveredCount }} of {{ shipments.length }} delivered</p>
      <p v-if="!editable">{{ cancelled ? 'This order was cancelled.' : 'Confirm the customer’s details before scheduling shipments.' }}</p>
      <form v-if="editable && canSchedule" class="shipment-form" @submit.prevent="schedule">
        <label for="first-dispatch">First planned dispatch</label>
        <input id="first-dispatch" v-model="firstDispatch" type="date" required />
        <button type="submit" :disabled="saving">Save monthly schedule</button>
      </form>
      <div class="shipment-list" aria-label="Shipment months">
        <button
          v-for="shipment in shipments"
          :key="shipment.month_number"
          type="button"
          :aria-pressed="shipment.month_number === selectedMonth"
          @click="selectedMonth = shipment.month_number"
        >
          <strong>Month {{ shipment.month_number }}</strong>
          <span>{{ stages[shipment.status].label }}</span>
          <time v-if="shipment.dispatch_date" :datetime="shipment.dispatch_date">{{ formatDate(shipment.dispatch_date) }}</time>
        </button>
      </div>
      <form v-if="selected" class="shipment-form" @submit.prevent="updateShipment">
        <h3>Month {{ selected.month_number }}</h3>
        <p v-if="selected.shipped_at">Shipped {{ formatDate(selected.shipped_at) }}</p>
        <p v-if="selected.delivered_at">Delivered {{ formatDate(selected.delivered_at) }}</p>
        <template v-if="showTracking">
          <label for="shipment-courier">Courier</label>
          <input id="shipment-courier" v-model.trim="tracking.courier" maxlength="100" :required="canUpdate" :readonly="!canUpdate" />
          <label for="shipment-number">Tracking number</label>
          <input id="shipment-number" v-model.trim="tracking.number" maxlength="120" :required="canUpdate" :readonly="!canUpdate" />
          <label for="shipment-url">Tracking link</label>
          <input id="shipment-url" v-model.trim="tracking.url" type="url" maxlength="1000" :readonly="!canUpdate" />
        </template>
        <div v-if="canUpdate" class="shipment-actions">
          <button v-if="stages[selected.status].next" type="submit" :value="stages[selected.status].next" :disabled="saving">
            {{ stages[selected.status].action }}
          </button>
          <button v-if="['shipped', 'delivered'].includes(selected.status)" type="submit" :value="selected.status" :disabled="saving">
            Save tracking details
          </button>
        </div>
      </form>
    </template>
  </section>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { supabase } from '../lib/supabase'
import { showToast } from '../stores/toast'

const props = defineProps({
  orderId: { type: String, required: true },
  confirmed: Boolean,
  cancelled: Boolean,
})
const emit = defineEmits(['updated'])
const shipments = ref([])
const selectedMonth = ref(1)
const firstDispatch = ref('')
const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const tracking = reactive({ courier: '', number: '', url: '' })
const stages = {
  scheduled: { label: 'Scheduled', next: 'packing', action: 'Start packing' },
  packing: { label: 'Packing', next: 'packed', action: 'Mark packed' },
  packed: { label: 'Packed', next: 'shipped', action: 'Mark shipped' },
  shipped: { label: 'Shipped', next: 'delivered', action: 'Mark delivered' },
  delivered: { label: 'Delivered' },
}
const selected = computed(() => shipments.value.find(shipment => shipment.month_number === selectedMonth.value))
const deliveredCount = computed(() => shipments.value.filter(shipment => shipment.status === 'delivered').length)
const editable = computed(() => props.confirmed && !props.cancelled)
const canSchedule = computed(() => !shipments.value.some(shipment =>
  shipment.dispatch_date && ['shipped', 'delivered'].includes(shipment.status)
))
const canUpdate = computed(() => editable.value && Boolean(selected.value?.dispatch_date))
const showTracking = computed(() => (
  (canUpdate.value && selected.value?.status === 'packed') ||
  ['shipped', 'delivered'].includes(selected.value?.status)
))
const dateFormat = new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur' })

function formatDate(value) {
  return dateFormat.format(new Date(value))
}

watch(selected, shipment => {
  tracking.courier = shipment?.courier_name ?? ''
  tracking.number = shipment?.tracking_number ?? ''
  tracking.url = shipment?.tracking_url ?? ''
})

watch(() => props.orderId, async orderId => {
  await loadShipments(orderId)
  selectedMonth.value = shipments.value.find(shipment => shipment.status !== 'delivered')?.month_number ?? 12
}, { immediate: true })

async function loadShipments(orderId = props.orderId) {
  loading.value = true
  loadError.value = ''
  const { data, error } = await supabase
    .from('bloomcare_shipments')
    .select('month_number,dispatch_date,status,courier_name,tracking_number,tracking_url,shipped_at,delivered_at,updated_at')
    .eq('order_id', orderId)
    .order('month_number')
  if (orderId !== props.orderId) return
  shipments.value = data ?? []
  firstDispatch.value = shipments.value[0]?.dispatch_date ?? ''
  if (error || !shipments.value.length) loadError.value = 'The shipment schedule could not be loaded. Refresh the order to try again.'
  loading.value = false
}

async function save(rpc, args, title) {
  if (saving.value) return
  saving.value = true
  try {
    const { error } = await supabase.rpc(rpc, { sale_id: props.orderId, ...args })
    if (error) throw error
    await loadShipments()
    showToast({ type: 'success', title, message: 'The update is visible in Semak Tempahan.' })
    if (args.target_status === 'delivered' && deliveredCount.value === shipments.value.length) emit('updated')
  } catch (error) {
    showToast({ type: 'error', title: 'Could not update shipments', message: error.message })
    if (error.code === '40001') await loadShipments()
  } finally {
    saving.value = false
  }
}

function schedule() {
  return save('bloomcare_schedule_shipments', {
    first_dispatch: firstDispatch.value,
    expected_first_date: shipments.value[0].dispatch_date,
  }, 'Monthly schedule saved')
}

function updateShipment(event) {
  if (!event.submitter?.value) return
  return save('bloomcare_update_shipment', {
    shipment_month: selected.value.month_number,
    expected_updated_at: selected.value.updated_at,
    target_status: event.submitter.value,
    courier: tracking.courier,
    tracking_code: tracking.number,
    courier_url: tracking.url,
  }, 'Shipment updated')
}
</script>

<style scoped>
p { margin: .5rem 0; color: #475569; }
.shipment-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 8px; margin: 18px 0; }
.shipment-list button { display: grid; gap: 3px; text-align: left; padding: 10px; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; color: #1e293b; }
.shipment-list button[aria-pressed="true"] { border-color: #193b60; background: #eff6ff; }
.shipment-list time { font-size: .8rem; }
.shipment-form { display: grid; gap: 8px; margin-top: 16px; }
.shipment-form input { width: 100%; min-width: 0; padding: 9px; border: 1px solid #cbd5e1; border-radius: 7px; }
.shipment-form button { justify-self: start; padding: 9px 13px; color: #fff; background: #193b60; border: 0; border-radius: 7px; }
.shipment-form button:disabled { opacity: .5; }
.shipment-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
