// The waitlist of cloud iPhones: on the landing page and on /cloud-phones. Its own file, so the
// landing page does not load the account pages' auth client.
'use client'

import { useActionState } from 'react'

type Result = { sent: boolean; error?: string }

// TODO: use a server action once they work on prerendered holocron pages: `/` answers their POST
// with 404 (spiceflow static pages take GET only). https://getspiceflow.com/react-data
async function send(_previous: Result, form: FormData): Promise<Result> {
  const failed = { sent: false, error: 'That did not work. Try again in a minute.' }
  const response = await fetch('/api/cloud-waitlist', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: form.get('email') }),
  }).catch(() => null)
  return response?.ok ? { sent: true } : failed
}

export function WaitlistForm({ defaultEmail }: { defaultEmail?: string }) {
  const [result, action, pending] = useActionState(send, { sent: false })
  if (result.sent) return <p role='status' className='m-0 flex min-h-10 items-center text-[15px] leading-6 text-foreground'>You are on the waitlist.</p>
  return (
    <form action={action} className='flex w-full flex-col gap-2'>
      <div className='flex flex-col gap-2'>
        <input
          type='email'
          name='email'
          required
          maxLength={254}
          defaultValue={defaultEmail}
          autoComplete='email'
          placeholder='Your email'
          aria-label='Your email'
          className='h-10 w-full rounded-full border border-white/[0.14] bg-transparent px-4 text-[15px] text-foreground outline-none placeholder:text-white/35 focus-visible:ring-2 focus-visible:ring-ring'
        />
        <button
          type='submit'
          disabled={pending}
          className='h-10 cursor-pointer rounded-full bg-foreground px-4 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap text-background transition-colors outline-none hover:bg-foreground/85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-60'
        >
          {pending ? 'Joining…' : 'Join the waitlist'}
        </button>
      </div>
      {result.error ? <p role='alert' className='m-0 text-[13px] leading-5 text-destructive'>{result.error}</p> : null}
    </form>
  )
}
