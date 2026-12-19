type Filters = Record<string, string>;
type Order = {
  id: string;
  order_number: string | null;
  plan: string;
  plan_name: string;
  amount_sen: number;
  quantity: number;
  member_id: string;
  email: string;
  referrer_name: string | null;
  referral_code: string | null;
  renewal_for: string | null;
  box_option: number | null;
  pad_brands: string[] | null;
  box_description: string | null;
  payment_state: string;
  chip_purchase_id: string | null;
  checkout_url: string | null;
  paid_at: string | null;
  receipt_provider: 'chip' | 'bloomcare';
  receipt_claimed_at: string | null;
  receipt_sent_at: string | null;
};

type Shipment = {
  month_number: number;
  dispatch_date: string | null;
  status: string;
  courier_name: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
};

const summaryColumns = 'id,order_number,plan,plan_name,amount_sen,quantity,payment_state,paid_at,renewal_for,box_description';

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

  function paidOrders(owner: Filters) {
    return request<Order[]>('bloomcare_checkouts', {
      ...owner, mode: `eq.${mode}`, payment_state: 'eq.paid',
      select: summaryColumns, order: 'paid_at.desc', limit: '50',
    });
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
    async activeReferral(code: string) {
      const rows = await request<Array<{ referral_code: string }>>('affiliates', {
        referral_code: `ilike.${code}`, status: 'eq.active', select: 'referral_code', limit: '2',
      });
      return rows.length === 1 ? rows[0].referral_code : null;
    },
    startRenewal(id: string, memberId: string) {
      return request<string | null>('rpc/bloomcare_start_renewal', {}, write('POST', {
        subscription_id: id, owner_id: memberId, checkout_mode: mode,
      }));
    },
    renewalDeadline(paidAt: string) {
      return request<string>('rpc/bloomcare_renewal_deadline', {}, write('POST', { initial_payment: paidAt }));
    },
    async paidRenewal(id: string) {
      return (await request<Order[]>('bloomcare_checkouts', {
        renewal_for: `eq.${id}`, mode: `eq.${mode}`, payment_state: 'eq.paid',
        select: summaryColumns, limit: '1',
      }))[0];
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
    list: (memberId: string) => paidOrders({ member_id: `eq.${memberId}` }),
    listForEmail: (email: string) => paidOrders({ email: `eq.${email}` }),
    async expiredReservations() {
      return request<Order[]>('bloomcare_checkouts', {
        mode: `eq.${mode}`, payment_state: 'eq.open',
        reserved_at: `lt.${new Date(Date.now() - 31 * 60 * 1000).toISOString()}`,
        order: 'reserved_at.asc', limit: '8',
      });
    },
    issueMemberCode(id: string, addressHash: string, proofHash: string) {
      return request<boolean>('rpc/bloomcare_issue_member_code', {}, write('POST', {
        challenge_id: id, address_hash: addressHash, proof_hash: proofHash,
      }));
    },
    claimMemberCode(id: string, proofHash: string) {
      return request<boolean>('rpc/bloomcare_claim_member_code', {}, write('POST', { challenge_id: id, proof_hash: proofHash }));
    },
    issueTrackingLink(reference: string, email: string, hash: string) {
      return request<string | null>('rpc/bloomcare_issue_tracking_link', {}, write('POST', {
        order_reference: reference, receipt_email: email, link_hash: hash,
      }));
    },
    claimTrackingLink(hash: string) {
      return request<string | null>('rpc/bloomcare_claim_tracking_link', {}, write('POST', { link_hash: hash }));
    },
    async delivery(id: string) {
      const filters = {
        id: `eq.${id}`,
        select: 'order_number,order_status,bloomcare_fulfilment_stage,bloomcare_fulfilment_times,courier_name,tracking_number,tracking_url,shipped_at,delivered_at',
      };
      const [orders, shipments] = await Promise.all([
        request<Array<{ order_number: string; order_status: string } & Record<string, string | Record<string, string> | null>>>('orders', filters),
        request<Shipment[]>('bloomcare_shipments', {
          order_id: `eq.${id}`,
          select: 'month_number,dispatch_date,status,courier_name,tracking_number,tracking_url,shipped_at,delivered_at',
          order: 'month_number',
        }),
      ]);
      return orders[0] ? { ...orders[0], shipments } : null;
    },
  };
}
