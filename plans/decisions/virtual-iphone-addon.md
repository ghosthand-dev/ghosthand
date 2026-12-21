# Virtual iPhones are a paid add-on with a 7-day trial (human)

- User, 2026-12-21: "digital iPhones will be behind an add-on that costs additionally 49 per
  month."
- User, 2026-12-21 (replaces the price above): "i want to make the digital iPhones. add-on. i
  have a seven days free trial so people can try it. i also want to make the price 99 instead
  of 49. i changed idea."
- Virtual iPhones on the user's own Mac need a $99/month add-on with a 7-day free trial, on top
  of the plan. USB iPhones keep the existing Free and Pro rules (`plan-device-limits.md`).
- Why: they cost us hosting, and they replace renting a phone. The trial lets people try a
  virtual iPhone before paying.
- Lost: virtual iPhones on the Free plan without paying.
- User, 2026-12-21, picked: "Per Mac" (Stripe quantity, like Pro: $99 for each Mac that runs
  virtual iPhones); "Card required" for the trial; "No, works on Free" (the add-on alone is
  enough, and virtual iPhones never take Free's one USB iPhone).
- (agent) A Mac takes an add-on slot on its first virtual iPhone lease, the same binding as
  Pro's Mac slots (`org_device`, its own kind), paid while its slot is below the quantity.
- Open: a phone count limit per Mac (today only RAM and disk limits).
- Lives in: `website/src/lib/billing.ts` once built.
