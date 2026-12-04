-- Annual Pro pricing includes GST. Existing subscription expiry dates stay intact.
BEGIN;

ALTER TABLE public.superadmin_billing_configs
  ADD COLUMN IF NOT EXISTS yearly_subscription_price_inr numeric(10,2)
    NOT NULL DEFAULT 5999.00;

UPDATE public.superadmin_billing_configs
  SET yearly_subscription_price_inr = 5999.00, updated_at = now();

UPDATE public.coupons SET is_active = false
  WHERE upper(trim(code)) = 'FREEVIP';

INSERT INTO public.coupons
  (code, discount_percent, is_100_percent_free, max_uses, valid_until, is_active)
VALUES ('KKWEBMARTFREEE', 100, true, NULL, NULL, true)
ON CONFLICT (code) DO UPDATE SET
  discount_percent = 100,
  is_100_percent_free = true,
  max_uses = NULL,
  valid_until = NULL,
  is_active = true;

NOTIFY pgrst, 'reload schema';
COMMIT;
