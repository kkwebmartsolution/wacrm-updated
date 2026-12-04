import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { yearlySubscriptionExpiry } from './subscription-plan';

const h = vi.hoisted(() => ({ from: vi.fn(), payu: vi.fn() }));
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ from: h.from }),
}));
vi.mock('@/lib/payments/payu', () => ({ createPayUPaymentDetails: h.payu }));
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: vi.fn() }));

import { POST as initiate } from '@/app/api/payments/payu/subscription/initiate/route';
import { POST as validate } from '@/app/api/subscriptions/coupon/validate/route';
import { POST as callback } from '@/app/api/payments/payu/callback/route';

const inserted: { table: string; value: Record<string, unknown> }[] = [];
let coupon: Record<string, unknown> | null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
  vi.clearAllMocks();
  inserted.length = 0;
  coupon = {
    id: 'coupon-1',
    code: 'KKWEBMARTFREEE',
    is_active: true,
    discount_percent: 100,
    is_100_percent_free: true,
    valid_until: null,
    max_uses: null,
    used_count: 0,
  };
  h.payu.mockReturnValue({ action: 'https://payment.example.test' });
  h.from.mockImplementation((table: string) => {
    const result = () => ({
      data:
        table === 'superadmin_billing_configs'
          ? {
              yearly_subscription_price_inr: 5999,
              monthly_subscription_price_inr: 499,
            }
          : table === 'coupons'
            ? coupon
            : {},
      error: null,
    });
    const chain = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => result(),
      single: async () => result(),
      update: () => chain,
      insert: (value: Record<string, unknown>) => {
        inserted.push({ table, value });
        return chain;
      },
      then: (resolve: (value: unknown) => void) => resolve(result()),
    };
    return chain;
  });
});
afterEach(() => vi.useRealTimers());

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('yearly Pro billing', () => {
  it('charges exactly 5999 including GST and records the yearly checkout term', async () => {
    const response = await initiate(request({ account_id: 'account-1' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      amount: 5999,
      productinfo: 'SUB|account-1|NONE|YEARLY',
    });
    expect(h.payu).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5999 })
    );
  });

  it.each(['FREEVIP', ' freevip '])(
    'rejects retired %s in validation and checkout even if the DB still enables it',
    async (code) => {
      coupon = { ...coupon, code: 'FREEVIP' };
      expect((await validate(request({ code }))).status).toBe(400);
      expect(
        (
          await initiate(
            request({ account_id: 'account-1', coupon_code: code })
          )
        ).status
      ).toBe(400);
      expect(h.payu).not.toHaveBeenCalled();
      expect(inserted).toEqual([]);
    }
  );

  it('validates the new free coupon against the yearly total', async () => {
    const response = await validate(request({ code: 'KKWEBMARTFREEE' }));
    expect(await response.json()).toMatchObject({
      valid: true,
      original_price_inr: 5999,
      final_price_inr: 0,
    });
  });

  it('activates the new free coupon for a full year without creating a payment', async () => {
    const response = await initiate(
      request({ account_id: 'account-1', coupon_code: 'KKWEBMARTFREEE' })
    );
    expect((await response.json()).is_free).toBe(true);
    expect(
      inserted.find((row) => row.table === 'subscriptions')?.value
    ).toMatchObject({
      amount_paid_inr: 0,
      applied_coupon_code: 'KKWEBMARTFREEE',
      expires_at: '2027-12-04T10:00:00.000Z',
    });
    expect(h.payu).not.toHaveBeenCalled();
  });

  it('rejects an unavailable coupon instead of charging the undiscounted amount', async () => {
    coupon = null;
    expect(
      (
        await initiate(
          request({ account_id: 'account-1', coupon_code: 'UNKNOWN' })
        )
      ).status
    ).toBe(400);
    expect(h.payu).not.toHaveBeenCalled();
  });

  it('uses the same rounded discounted total in validation and payment', async () => {
    coupon = {
      ...coupon,
      code: 'PROMO15',
      discount_percent: 15,
      is_100_percent_free: false,
    };
    const quote = await (await validate(request({ code: 'PROMO15' }))).json();
    const payment = await (
      await initiate(
        request({ account_id: 'account-1', coupon_code: 'PROMO15' })
      )
    ).json();
    expect(quote.final_price_inr).toBe(5099.15);
    expect(payment.amount).toBe(quote.final_price_inr);
  });

  it.each([
    ['SUB|account-1|NONE|YEARLY', '2027-12-04T10:00:00.000Z'],
    ['SUB|account-1|NONE', '2027-01-03T10:00:00.000Z'],
  ])('fulfills the purchased term for %s', async (productinfo, expiry) => {
    const response = await callback(
      request({
        txnid: 'SUB_test',
        status: 'success',
        productinfo,
        amount: '5999.00',
      })
    );
    expect(response.status).toBe(303);
    expect(
      inserted.find((row) => row.table === 'subscriptions')?.value.expires_at
    ).toBe(expiry);
  });

  it('clamps leap-day annual expiry to February 28', () => {
    expect(
      yearlySubscriptionExpiry(new Date('2028-02-29T10:00:00Z')).toISOString()
    ).toBe('2029-02-28T10:00:00.000Z');
  });
});
