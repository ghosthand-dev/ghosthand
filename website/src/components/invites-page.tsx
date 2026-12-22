// /admin/invites: who may rent a cloud iPhone while CLOUD_PHONE_SALES is `invite`, and who left an
// email to hear when access opens (cloud/access.ts). CLOUD_ADMINS only.

import type { ReactNode } from 'react'
import { Head, Link, router } from 'spiceflow/react'
import type { listCloudAccess } from '../cloud/access.ts'
import { formatDay } from '../lib/billing.ts'
import { InviteForm, RowAction } from './account-client.tsx'

type FormAction = (formData: FormData) => Promise<void>

export function InvitesPage({ sales, requested, invited, invite, removeInvite }: Awaited<ReturnType<typeof listCloudAccess>> & {
  sales: string
  invite: FormAction
  removeInvite: FormAction
}) {
  return (
    <div className='min-h-screen bg-background text-sm text-foreground antialiased'>
      <Head>
        <Head.Title>Cloud invites</Head.Title>
        <Head.Meta name='robots' content='noindex' />
      </Head>
      <nav className='border-b border-border'>
        <div className='mx-auto flex max-w-2xl flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 sm:px-8'>
          <Link href={router.href('/dashboard')} className='font-semibold tracking-tight'>ghosthand</Link>
          <span className='text-muted-foreground/50'>/</span>
          <Link href={router.href('/admin/fleet')} className='text-muted-foreground hover:text-foreground'>Cloud fleet</Link>
          <span className='text-muted-foreground/50'>/</span>
          <span className='font-medium'>Invites</span>
        </div>
      </nav>

      <main className='mx-auto flex max-w-2xl flex-col gap-10 px-5 py-8 sm:px-8'>
        <div className='flex flex-col gap-4'>
          <div className='flex flex-col gap-1'>
            <h1 className='text-2xl font-semibold tracking-tight'>Cloud iPhone invites</h1>
            <p className='text-pretty text-muted-foreground'>
              An invited email can rent and renew cloud iPhones after it signs in. No email is sent: tell the person yourself.
              {sales === 'invite' ? null : <> Sales are <code className='font-mono text-foreground'>{sales}</code> now, so invites do nothing.</>}
            </p>
          </div>
          <InviteForm action={invite} />
        </div>

        <People title='Waiting to hear' empty='Nobody left an email yet.'>
          {requested.map(({ email, requestedAt }) => (
            <Person key={email} email={email} detail={requestedAt ? `Asked ${formatDay(requestedAt)}` : null}>
              <form action={invite}>
                <input type='hidden' name='email' value={email} />
                <button type='submit' className='h-8 cursor-pointer rounded-md border border-border px-3 text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'>Invite</button>
              </form>
            </Person>
          ))}
        </People>

        <People title='Invited' empty='Nobody is invited yet. Admins can always rent.'>
          {invited.map(({ email, invitedAt }) => (
            <Person key={email} email={email} detail={invitedAt ? `Invited ${formatDay(invitedAt)}` : null}>
              <RowAction action={removeInvite} name='email' value={email} pendingText='Removing…'>Remove</RowAction>
            </Person>
          ))}
        </People>
      </main>
    </div>
  )
}

function People({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <section className='flex flex-col gap-3'>
      <h2 className='text-base font-semibold tracking-tight'>
        {title} <span className='font-normal text-muted-foreground tabular-nums'>{children.length}</span>
      </h2>
      {children.length
        ? <ul className='flex flex-col divide-y divide-border rounded-lg border border-border'>{children}</ul>
        : <p className='rounded-lg border border-dashed border-border px-4 py-6 text-center text-muted-foreground'>{empty}</p>}
    </section>
  )
}

function Person({ email, detail, children }: { email: string; detail: string | null; children: ReactNode }) {
  return (
    <li className='flex items-center gap-4 px-4 py-3'>
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className='truncate font-medium' title={email}>{email}</span>
        <span className='text-xs text-muted-foreground'>{detail}</span>
      </div>
      {children}
    </li>
  )
}
