type Filters = Record<string, string>;
type Order = {
  id: string;
  plan: string;
  plan_name: string;
  amount_sen: number;
  quantity: number;
  member_id: string;
  email: string;
  payment_state: string;
  chip_purchase_id: string | null;
  checkout_url: string | null;
  paid_at: string | null;
};

const summaryColumns = 'id,plan,plan_name,amount_sen,quantity,payment_state,paid_at';

export function createStore(origin: string, serviceKey: string, mode: string) {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  async function request<T>(path: string, filters: Filters, init: RequestInit = {}): Promise<T> {
    const url = new URL(`/rest/v1/${path}`, origin);
    url.search = new URLSearchParams(filters).toString();
    const response = await fetch(url, {
      ...init,
      headers: { ...headers, ...init.headers },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Order database HTTP ${response.status}`);
    const data = await response.text();
    return data ? JSON.parse(data) : null as T;
  }

  function where(id: string, memberId?: string) {
    return { id: `eq.${id}`, mode: `eq.${mode}`, ...(memberId && { member_id: `eq.${memberId}` }) };
  }

  function write(method: string, data: object, preference?: string) {
    return {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(preference && { Prefer: preference }),
      },
      body: JSON.stringify(data),
    };
  }

  return {
    async get(id: string, memberId?: string) {
      return (await request<Order[]>('bloomcare_checkouts', where(id, memberId)))[0];
    },
    async insert(data: object) {
      await request('bloomcare_checkouts', {}, write('POST', { ...data, mode }, 'resolution=ignore-duplicates,return=minimal'));
    },
    async update(id: string, match: Filters, data: object) {
      return (await request<Order[]>('bloomcare_checkouts', { ...where(id), ...match },
        write('PATCH', data, 'return=representation')))[0];
    },
    reserve(id: string) {
      return request<string>('rpc/bloomcare_reserve_payment', {}, write('POST', {
        checkout_id: id,
        payment_mode: mode,
      }));
    },
    async confirm(id: string, purchaseId: string, method: string) {
      await request('rpc/bloomcare_confirm_payment', {}, write('POST', {
        checkout_id: id,
        purchase_id: purchaseId,
        gateway_method: method,
        payment_mode: mode,
      }));
    },
    async list(memberId: string) {
      return request<Order[]>('bloomcare_checkouts', {
        member_id: `eq.${memberId}`, mode: `eq.${mode}`, payment_state: 'eq.paid',
        select: summaryColumns, order: 'paid_at.desc', limit: '50',
      });
    },
    async expiredReservations() {
      return request<Order[]>('bloomcare_checkouts', {
        mode: `eq.${mode}`, payment_state: 'eq.open',
        reserved_at: `lt.${new Date(Date.now() - 31 * 60 * 1000).toISOString()}`,
        order: 'reserved_at.asc', limit: '8',
      });
    },
    async delivery(id: string) {
      const filters = {
        id: `eq.${id}`,
        select: 'order_number,order_status,bloomcare_fulfilment_stage,bloomcare_fulfilment_times,courier_name,tracking_number,tracking_url,shipped_at,delivered_at',
      };
      return (await request<Array<Record<string, string | Record<string, string> | null>>>('orders', filters))[0];
    },
  };
}
