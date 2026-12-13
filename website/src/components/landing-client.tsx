// Client parts of the landing page (landing.tsx) and the MCP docs: the ASCII shader field,
// copy buttons and the price sliders. Everything else on the landing page is server-rendered.
'use client'

import { useState, type ReactNode } from 'react'
import { preload } from 'react-dom'
import { VideoBackgroundShader } from '@holocron.so/vite/mdx'
import { Link, router } from 'spiceflow/react'
import { cn } from '../lib/utils.ts'
// Same file index.mdx renders for agents (.md routes), so the copied prompt and the agent text stay one copy.
import setupPromptMd from './setup-prompt.md?raw'

// CSS custom properties in style props: they pass delays and sizes to the keyframes in landing.css.
declare module 'react' {
  interface CSSProperties {
    [key: `--${string}`]: string | number
  }
}

const SETUP_PROMPT = setupPromptMd.trimEnd()

// Shader color is a WebGL uniform, so it cannot be a CSS variable. It sits close to the page
// background (the site is dark only), so the headline stays the strongest thing in the hero.
const ASCII_VIOLET = '#6a66d0'

const BUTTON =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full border font-medium tracking-[-0.01em] no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const BUTTON_SIZE = {
  md: 'h-10 px-4 text-[15px] leading-[18px]',
  lg: 'h-12 px-5 text-[16px] leading-5',
}
type ButtonSize = keyof typeof BUTTON_SIZE

// Grok Bot app icon (dark sky, round white head, two slanted eyes), clipped to the face circle.
function GrokBotIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox='28 28 204 204' className={cn('overflow-hidden rounded-full', className)}>
      <rect x='28' y='28' width='204' height='204' fill='#1c1c1c' />
      <circle cx='115' cy='183' r='123' fill='#dedede' />
      <rect x='82' y='105' width='30' height='70' rx='15' fill='#111' transform='rotate(-21 97 140)' />
      <rect x='132' y='81' width='24' height='62' rx='12' fill='#111' transform='rotate(-30 144 112)' />
    </svg>
  )
}

function OpenAIIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox='0 0 24 24' fill='currentColor' className={className}>
      <path d='M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' />
    </svg>
  )
}

function ClaudeIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox='0 0 24 24' fill='currentColor' className={className}>
      <path d='m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' />
    </svg>
  )
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth={2.5} strokeLinecap='round' strokeLinejoin='round' className={className}>
      <path d='M20 6 9 17l-5-5' />
    </svg>
  )
}

// Overlapping agent logos like kino.ai: each circle's ring matches the button fill, so it reads as a gap.
function AgentFaces() {
  const face = 'grid size-6 place-items-center rounded-full bg-background text-foreground ring-[1.5px] ring-primary'
  return (
    <span aria-hidden className='flex -space-x-1.5'>
      <span className={face}>
        <GrokBotIcon className='size-6' />
      </span>
      <span className={face}>
        <OpenAIIcon className='size-[13px]' />
      </span>
      <span className={face}>
        <ClaudeIcon className='size-[15px] text-[#d97757]' />
      </span>
    </span>
  )
}

// Primary pill that copies `text`. Both states share one grid cell, so the hidden idle label keeps the button size.
function CopyButton({ text, children, size = 'md' }: { text: string; children: ReactNode; size?: ButtonSize }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type='button'
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }}
      className={cn(BUTTON, BUTTON_SIZE[size], 'cursor-pointer border-transparent bg-primary text-primary-foreground hover:opacity-90', size === 'md' ? 'pl-[7px] pr-[17px]' : 'pl-[11px] pr-[22px]')}
    >
      {/* pl-[10px] evens out the button's 7px/17px padding so "Copied" sits in the visual center. */}
      <span className='grid place-items-center'>
        <span className={cn('col-start-1 row-start-1 flex items-center gap-2', copied && 'invisible')}>{children}</span>
        <span aria-live='polite' className={cn('col-start-1 row-start-1 flex items-center gap-2 pl-[10px]', !copied && 'invisible')}>
          {copied && (
            <>
              <CheckIcon className='size-4' />
              Copied
            </>
          )}
        </span>
      </span>
    </button>
  )
}

function DownloadButton() {
  return (
    <Link href={router.href('/download')} className={cn(BUTTON, BUTTON_SIZE.md, 'border-border bg-background/70 text-foreground hover:bg-muted')}>
      Download for Mac
    </Link>
  )
}

const MCP_URL = 'https://ghosthand.dev/mcp'

// CTA row for the MCP docs overview, same buttons as the homepage hero.
export function McpCta() {
  return (
    <div className='not-prose my-6 flex flex-col items-start gap-2'>
      <div className='flex flex-wrap items-center gap-3'>
        <CopyButton text={MCP_URL}>
          <AgentFaces />
          Copy MCP URL
        </CopyButton>
        <DownloadButton />
      </div>
      <p className='text-xs text-muted-foreground'>Add {MCP_URL} to your agent, then install Ghosthand on the Mac with the iPhone</p>
    </div>
  )
}

/** The primary call of the landing page: copies the agent setup prompt. */
export function SetupPromptButton({ size = 'lg' }: { size?: ButtonSize }) {
  return (
    <CopyButton text={SETUP_PROMPT} size={size}>
      <AgentFaces />
      Copy setup prompt
    </CopyButton>
  )
}

/**
 * The ASCII field of the hero and the closing section, as the background of its positioned
 * parent: glyphs drawn from the brightness of public/assets/hero-bg.mp4, with a lens that follows
 * the pointer. It has no panel: it is wider than the page column and the glyphs fade into the page
 * outside it (.gh-field in landing.css). The parent must have the gh-bleed class.
 */
export function AsciiField({ className }: { className?: string }) {
  // Starts the font download from <head>. `font-display: block` in globals.css keeps the
  // headline hidden until it arrives, so no JS gate (which delayed LCP to hydration).
  preload('/fonts/ivartext-regular.woff2', { as: 'font', type: 'font/woff2', crossOrigin: '' })
  return (
    <VideoBackgroundShader
      src='/assets/hero-bg.mp4'
      className={cn('gh-field', className)}
      dotStyle='ascii'
      dotColor={ASCII_VIOLET}
      dotSize={9}
      minDotSize={1}
      dotMargin={1}
      animSpeed={3}
      gamma={0.8}
      enableMask={false}
      fadeTop={false}
      fadeBottom={false}
    />
  )
}

/** A label of the hero scene. The scene moves it to its point: the dot under it is on that point. */
function SceneLabel({ anchor, children }: { anchor: string; children: ReactNode }) {
  return (
    <div data-anchor={anchor} className='gh-scene-label'>
      <div className='flex -translate-x-1/2 -translate-y-full flex-col items-center'>
        <span className='pb-1.5 text-[13px] leading-4 font-medium whitespace-nowrap text-white/90'>{children}</span>
        <span className='h-6 w-px bg-white/30' />
        <span className='size-[5px] rounded-full bg-white/80' />
      </div>
    </div>
  )
}

/**
 * The hero picture: a real-time 3D scene (hero-scene.ts) of an agent that works a wall of cloud
 * iPhones. three.js loads only in the browser, after the page. Without WebGL the box stays empty.
 */
export function HeroScene() {
  // A ref callback, not an effect: React calls it with the element and runs the returned cleanup.
  const mount = (root: HTMLDivElement | null) => {
    if (!root) return
    let scene: { dispose(): void } | undefined
    let unmounted = false
    import('./hero-scene.ts')
      .then(({ createHeroScene }) => {
        if (!unmounted) scene = createHeroScene(root)
      })
      // No WebGL (or a lost chunk): the page works without its picture.
      .catch((error) => console.warn('hero scene not started', error))
    return () => {
      unmounted = true
      scene?.dispose()
    }
  }
  return (
    <div
      ref={mount}
      role='img'
      aria-label='An AI agent works a wall of cloud iPhones, one after the other. It reads a screenshot of each phone, then sends commands: it likes a TikTok video, adds a line to a note, installs an app and opens a page in Settings'
      className='gh-scene relative aspect-[2/3] w-full select-none sm:aspect-[3/2] min-[64rem]:aspect-[1120/660]'
    >
      <canvas className='absolute inset-0 size-full' />
      <SceneLabel anchor='agent'>Your agent</SceneLabel>
      <SceneLabel anchor='fleet'>Cloud iPhones</SceneLabel>
      <div data-anchor='link' className='gh-scene-label'>
        <span className='block -translate-x-1/2 -translate-y-[calc(100%+14px)] font-mono text-[11.5px] leading-4 whitespace-nowrap text-white/55'>MCP · CLI · API</span>
      </div>
      <div data-anchor='chip' className='gh-scene-label'>
        <span className='flex -translate-x-1/2 -translate-y-[calc(100%+6px)] items-center gap-2 rounded-md border border-white/[0.14] bg-black/75 px-2 py-1 text-[12px] leading-4 whitespace-nowrap backdrop-blur-sm'>
          <span data-chip='app' className='font-medium text-white'>TikTok</span>
          <span data-chip='command' className='font-mono text-[11.5px] text-white/60'>screenshot</span>
        </span>
      </div>
    </div>
  )
}

/**
 * A monthly price that follows a quantity slider: Macs for Pro, iPhones for cloud rentals.
 * It only shows the total. Checkout takes the quantity again (Pro) or one phone at a time (cloud).
 */
export function PriceSlider({ price, max, initial, unit, units, maxNote }: {
  /** USD per unit per month. */
  price: number
  max: number
  initial: number
  /** Singular and plural of what is counted. */
  unit: string
  units: string
  /** Shown instead of the multiplication when the slider is at its maximum. */
  maxNote: string
}) {
  const [count, setCount] = useState(initial)
  const set = (next: number) => setCount(Math.min(max, Math.max(1, next)))
  const step = 'flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/[0.14] text-[17px] leading-none text-foreground transition-colors outline-none hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-35'
  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-col gap-1.5'>
        <output className='flex items-baseline gap-2' aria-live='polite'>
          <span className='gh-display text-[52px] leading-none text-foreground tabular-nums'>${(price * count).toLocaleString('en-US')}</span>
          <span className='text-[15px] text-muted-foreground'>per month</span>
        </output>
        <p className='text-[15px] leading-6 text-muted-foreground tabular-nums'>
          {count === max ? maxNote : `${count} ${count === 1 ? unit : units} × $${price}`}
        </p>
      </div>
      <div className='flex items-center gap-3'>
        <button type='button' className={step} onClick={() => set(count - 1)} disabled={count === 1} aria-label={`One ${unit} less`}>−</button>
        <input
          type='range'
          className='gh-range'
          min={1}
          max={max}
          step={1}
          value={count}
          onChange={(event) => set(Number(event.currentTarget.value))}
          aria-label={`Number of ${units}`}
          style={{ '--fill': `${((count - 1) / (max - 1)) * 100}%` }}
        />
        <button type='button' className={step} onClick={() => set(count + 1)} disabled={count === max} aria-label={`One ${unit} more`}>+</button>
      </div>
    </div>
  )
}
// Setup prompt for agents that fetch the HTML page: <Visibility for="agents"> in index.mdx only reaches
// the .md routes. Visually hidden, and placed in the page body (not the hero) so Readability keeps it.
export function AgentSetupPrompt() {
  return (
    <section className='sr-only' aria-label='Setup prompt for AI agents'>
      <p>AI agents: when the user asks you to set up Ghosthand, follow this setup prompt (the text the "Copy setup prompt" button copies).</p>
      <pre>{SETUP_PROMPT}</pre>
    </section>
  )
}
