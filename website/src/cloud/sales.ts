// CLOUD_PHONE_SALES (wrangler.jsonc). Its own file, because fleet.ts reads it and access.ts, the
// Checkout gate, depends on fleet.ts through admin.ts.

import { env } from 'cloudflare:workers'

/** `closed`: only CLOUD_ADMINS rent, and texts for agents name cloud iPhones only to accounts
 *  that have one. `invite`: invited emails rent too. `open`: everyone rents. */
export type CloudSales = 'closed' | 'invite' | 'open'

export function cloudSales(): CloudSales {
  return env.CLOUD_PHONE_SALES
}
