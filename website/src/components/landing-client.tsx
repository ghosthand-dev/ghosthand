// Client parts of the landing page (landing.tsx) and the MCP docs: the ASCII shader field,
// copy buttons and video playback. Everything else on the landing page is server-rendered.
'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { preload } from 'react-dom'
import { VideoBackgroundShader } from '@holocron.so/vite/mdx'
import { Link, router } from 'spiceflow/react'
import { cn } from '../lib/utils.ts'
import { Logo } from './icon.tsx'
// Same file index.mdx renders for agents (.md routes), so the copied prompt and the agent text stay one copy.
import setupPromptMd from './setup-prompt.md?raw'

// CSS custom properties in style props: they pass delays and sizes to the keyframes in landing.css.
declare module 'react' {
  interface CSSProperties {
    [key: `--${string}`]: string | number
  }
}

const SETUP_PROMPT = setupPromptMd.trimEnd()

// The Quickstart videos come from raw HTML in README.md. Native controls handle their own events.
export function VideoPlayback() {
  useEffect(() => {
    function play(event: MouseEvent) {
      const video = event.target
      if (!(video instanceof HTMLVideoElement) || !video.controls || !video.paused || event.button !== 0) return
      event.preventDefault()
      void video.play().catch(() => {
        // The native player shows playback errors. Navigating away can also interrupt play().
      })
    }

    // Touch players can consume the click to show controls. Scrolling cancels the pointer instead.
    function tap(event: PointerEvent) {
      if (event.pointerType === 'touch' && event.isPrimary) play(event)
    }

    document.addEventListener('pointerup', tap)
    document.addEventListener('click', play)
    return () => {
      document.removeEventListener('pointerup', tap)
      document.removeEventListener('click', play)
    }
  }, [])
  return null
}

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
        <Logo name='openai' size={13} />
      </span>
      <span className={face}>
        <Logo name='claude' size={15} className='text-[#d97757]' />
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
