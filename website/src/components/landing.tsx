// ghosthand.dev landing page (index.mdx renders it in holocron's custom mode, so the navbar and
// footer are holocron's). The look follows cursor.com and linear.app: section openers that are a
// claim plus its gray explanation, hairline borders instead of filled cards, small radii and few
// loops. The product tiles are the soft part: large radii, light, mist and drawn cables.
// The hero is text on the shader field (AsciiField), with no picture. Dark only and neutral: the
// violet primary is for the main buttons and the shader field behind the hero text and the
// closing call. Everything else is gray.
//
// Breakpoints: use min-[64rem]: here, never lg:. Holocron sets lg in px, which Tailwind sorts before
// the rem breakpoints, so an sm: class on the same property would win over lg:.
//
// Phones in the cards are HTML, not recordings: Phone is an iPhone frame and its screens are sized
// in em, so they scale with the frame.
//
// Copy rules: prices come from lib/billing.ts. The page is first about the user's own iPhones on
// their Macs. "Virtual iPhone" is the only name for the ones that run on the user's Mac: say
// nothing about how they run. Cloud iPhones are real iOS in the cloud: say nothing about how they
// are hosted, and that they are by invitation (CLOUD_PHONE_SALES, read at build time: the page is
// prerendered). Never promise when access opens, or that an app accepts the VPN.

import type { ReactNode } from 'react'
import { env } from 'cloudflare:workers'
import { Link } from 'spiceflow/react'
import { CLOUD_PHONE_PRICE, FREE_TASKS_PER_MONTH, PRO_PRICE_PER_MAC, VIRTUAL_IPHONE_PRICE_PER_MAC, VIRTUAL_IPHONE_TRIAL_DAYS } from '../lib/billing.ts'
import { cn } from '../lib/utils.ts'
import { CloudNoticeForm } from './cloud-notice-form.tsx'
import { AsciiField, SetupPromptButton, VideoPlayback } from './landing-client.tsx'
import { Icon, Logo } from './icon.tsx'
import type { IconName, LogoName } from './icons.ts'

const MCP_URL = 'https://ghosthand.dev/mcp'

const BUTTON = {
  primary: 'bg-primary text-primary-foreground hover:opacity-90',
  secondary: 'border border-white/[0.14] text-foreground hover:bg-white/[0.06]',
}
const BUTTON_BASE =
  'inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

/** Routes that redirect out of the app (Stripe), hash links and mail links must not use the client router. */
function isPlainHref(href: string) {
  return /^(#|https?:|mailto:)/.test(href)
}

/** `plain` is for routes that redirect out of the app (Stripe). */
function ButtonLink({ href, variant = 'primary', plain, className, children }: { href: string; variant?: keyof typeof BUTTON; plain?: boolean; className?: string; children: ReactNode }) {
  const classes = cn(BUTTON_BASE, BUTTON[variant], className)
  if (plain || isPlainHref(href)) return <a href={href} className={classes}>{children}</a>
  return <Link href={href} className={classes}>{children}</Link>
}

/** A text link with an arrow: the quiet call of a card. */
function ArrowLink({ href, children }: { href: string; children: ReactNode }) {
  const classes = 'group/link inline-flex items-center gap-1.5 text-[15px] font-medium text-foreground no-underline'
  const content = (
    <>
      {children}
      <Icon name='arrow-right' size={16} className='text-white/45 transition-transform group-hover/link:translate-x-0.5 group-hover/link:text-white' />
    </>
  )
  if (isPlainHref(href)) return <a href={href} className={classes}>{content}</a>
  return <Link href={href} className={classes}>{content}</Link>
}

function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('gh-display text-[30px] leading-[1.12] text-foreground sm:text-[38px]', className)}>{children}</h2>
}

/** A section opener: the claim in white and its explanation in gray, as one heading. */
function Statement({ title, children }: { title: string; children: ReactNode }) {
  return (
    <h2 className='gh-display max-w-[840px] text-[26px] leading-[1.2] text-pretty text-foreground sm:text-[34px] sm:leading-[1.18]'>
      {title} <span className='text-white/45'>{children}</span>
    </h2>
  )
}

function Lead({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('text-[16px] leading-[26px] tracking-[-0.01em] text-pretty text-muted-foreground', className)}>{children}</p>
}

/** The surface of a card: a hairline and a small radius, no fill unless the card adds one. */
const FRAME = 'overflow-hidden rounded-[14px] border border-(--gh-line)'

/** A soft patch of the page color behind its siblings: keeps the glyphs out from under the text. */
function Scrim() {
  return <div aria-hidden='true' className='absolute -inset-x-6 -inset-y-8 rounded-[50%] bg-background/90 blur-2xl sm:-inset-x-14 sm:-inset-y-10' />
}
/** Side buttons as [side, top, height] in percent of the frame: action, volume up, volume down, power. */
const PHONE_BUTTONS: ['left' | 'right', number, number][] = [['left', 16.5, 3.4], ['left', 23, 6.4], ['left', 31, 6.4], ['right', 26, 10]]

/** iPhone frame: titanium band, black bezel, Dynamic Island, glass. Radii are percentages so the
 *  frame scales with its width. Children are a screen. */
function Phone({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  return (
    <div role='img' aria-label={label} className={cn('relative shrink-0', className)}>
      {PHONE_BUTTONS.map(([side, top, height]) => (
        <span key={top} className={cn('gh-phone-button absolute w-[1.4%]', side === 'left' ? '-left-[0.75%] rounded-l-[2px]' : '-right-[0.75%] rounded-r-[2px]')} style={{ top: `${top}%`, height: `${height}%` }} />
      ))}
      <div className='gh-phone-band relative rounded-[17.6%/8.2%] p-[1.2%]'>
        <div className='rounded-[16.9%/7.8%] bg-black p-[2.1%]'>
          <div className='gh-screen relative aspect-[540/1174] w-full overflow-hidden rounded-[14.6%/6.7%] bg-black'>
            <div className='gh-ui text-white'>{children}</div>
            <span className='absolute top-[1.7%] left-1/2 flex h-[4%] w-[30%] -translate-x-1/2 items-center justify-end rounded-full bg-black pr-[4%]'>
              <span className='gh-phone-lens aspect-square h-[42%] rounded-full' />
            </span>
            <span className='gh-phone-glass pointer-events-none absolute inset-0' />
          </div>
        </div>
      </div>
    </div>
  )
}

function StatusBar() {
  return (
    <div className='absolute inset-x-0 top-0 flex h-[3em] items-end justify-between px-[2.6em] pb-[0.2em] font-semibold'>
      <span className='text-[0.95em]'>9:41</span>
      <span className='flex items-center gap-[0.3em]'>
        <Icon name='signal' size='1.05em' strokeWidth={2.6} />
        <Icon name='wifi' size='1.05em' strokeWidth={2.6} />
        <Icon name='battery-full' size='1.4em' />
      </span>
    </div>
  )
}

type App = { name: string; icon: IconName; color: string }

const HOME_APPS: App[] = [
  { name: 'Messages', icon: 'message-circle', color: 'linear-gradient(#5df777, #0abb29)' },
  { name: 'Photos', icon: 'image', color: 'linear-gradient(#ffb23f, #f0507a)' },
  { name: 'Camera', icon: 'camera', color: 'linear-gradient(#4a4a4f, #232326)' },
  { name: 'Maps', icon: 'map', color: 'linear-gradient(#6fd17c, #2f9fe8)' },
  { name: 'Clock', icon: 'clock', color: 'linear-gradient(#2c2c2e, #101012)' },
  { name: 'Files', icon: 'folder-open', color: 'linear-gradient(#5ab8ff, #1a7af0)' },
  { name: 'Settings', icon: 'settings', color: 'linear-gradient(#a3a3a8, #6b6b70)' },
  { name: 'Weather', icon: 'cloud', color: 'linear-gradient(#3f8cf2, #7cc4ff)' },
  { name: 'Calendar', icon: 'calendar', color: 'linear-gradient(#ff6b5e, #e8372c)' },
  { name: 'Notes', icon: 'notebook-pen', color: 'linear-gradient(#ffd95a, #f5b300)' },
  { name: 'Reminders', icon: 'list-checks', color: 'linear-gradient(#8f8af5, #5b54e0)' },
  { name: 'Wallet', icon: 'wallet', color: 'linear-gradient(#3a3a3f, #17171a)' },
  { name: 'Health', icon: 'heart', color: 'linear-gradient(#ff7aa5, #f0326e)' },
  { name: 'Podcasts', icon: 'podcast', color: 'linear-gradient(#c873f5, #8a3be0)' },
  { name: 'Books', icon: 'book-open', color: 'linear-gradient(#ffa64d, #f07a1a)' },
  { name: 'Store', icon: 'shopping-bag', color: 'linear-gradient(#4fb6ff, #1a7af0)' },
]
const DOCK_APPS: App[] = [
  { name: 'Phone', icon: 'phone', color: 'linear-gradient(#5df777, #0abb29)' },
  { name: 'Safari', icon: 'compass', color: 'linear-gradient(#5ab8ff, #1a7af0)' },
  { name: 'Mail', icon: 'mail', color: 'linear-gradient(#49b3ff, #1667e8)' },
  { name: 'Music', icon: 'music', color: 'linear-gradient(#ff5f6d, #f0243f)' },
]

const WALLPAPERS = {
  graphite: 'radial-gradient(120% 75% at 25% 0%, #56565c 0%, #232326 42%, #060607 100%)',
  slate: 'radial-gradient(120% 75% at 75% 0%, #4a5058 0%, #1e2125 42%, #050607 100%)',
  stone: 'radial-gradient(120% 75% at 40% 0%, #5c5853 0%, #262422 42%, #070606 100%)',
}
type Wallpaper = keyof typeof WALLPAPERS

function AppIcon({ app, named }: { app: App; named?: boolean }) {
  return (
    <div className='flex flex-col items-center gap-[0.45em]'>
      <span className='flex size-[4.4em] items-center justify-center rounded-[1.05em] text-white shadow-[0_0.2em_0.5em_rgb(0_0_0/0.25)]' style={{ background: app.color }}>
        <Icon name={app.icon} size='2.3em' />
      </span>
      {named ? <span className='text-[0.78em] leading-none font-medium text-white/95'>{app.name}</span> : null}
    </div>
  )
}

function HomeScreen({ wallpaper = 'graphite' }: { wallpaper?: Wallpaper }) {
  return (
    <div className='absolute inset-0' style={{ background: WALLPAPERS[wallpaper] }}>
      <StatusBar />
      <div className='absolute inset-x-[1.9em] top-[6.4em] grid grid-cols-4 gap-y-[1.6em]'>
        {HOME_APPS.map((app) => <AppIcon key={app.name} app={app} named />)}
      </div>
      <div className='absolute inset-x-[1em] bottom-[1.1em] flex justify-around rounded-[2.2em] bg-white/[0.16] px-[0.5em] py-[0.9em]'>
        {DOCK_APPS.map((app) => <AppIcon key={app.name} app={app} />)}
      </div>
    </div>
  )
}

function LockScreen({ wallpaper }: { wallpaper: Wallpaper }) {
  return (
    <div className='absolute inset-0 flex flex-col items-center' style={{ background: WALLPAPERS[wallpaper] }}>
      <StatusBar />
      <span className='mt-[7.4em] text-[1.25em] font-medium text-white/80'>Wednesday 9</span>
      <span className='text-[6.4em] leading-[1.05] font-semibold tracking-[-0.03em] text-white/95'>9:41</span>
      <span className='absolute bottom-[0.9em] h-[0.4em] w-[9em] rounded-full bg-white/80' />
    </div>
  )
}

// The agents people use most (JetBrains survey 2026, GitHub stars), then MCP for every other client.
const AGENTS: { name: string; logo: LogoName }[] = [
  { name: 'Claude Code', logo: 'claude' },
  { name: 'Codex', logo: 'codex' },
  { name: 'Cursor', logo: 'cursor' },
  { name: 'GitHub Copilot', logo: 'copilot' },
  { name: 'OpenCode', logo: 'opencode' },
  { name: 'Gemini CLI', logo: 'gemini' },
  { name: 'Cline', logo: 'cline' },
  { name: 'Devin', logo: 'devin' },
  { name: 'Amp', logo: 'amp' },
  { name: 'Grok', logo: 'grok' },
  { name: 'ChatGPT', logo: 'openai' },
  { name: 'MCP', logo: 'mcp' },
]

/** The agents it works with, as a logo marquee. The track holds the list twice and moves left by
 *  one list, so the loop has no seam. Screen readers get the first list only. */
function Agents() {
  return (
    <div className='flex flex-col items-center gap-7'>
      <span className='text-[14px] leading-6 text-muted-foreground'>Works with the agent you already use</span>
      <div className='gh-marquee w-full overflow-hidden'>
        <div className='gh-marquee-track flex w-max'>
          {[false, true].map((copy) => (
            <ul key={String(copy)} aria-hidden={copy || undefined} className='gh-marquee-list m-0 flex shrink-0 list-none items-center gap-10 p-0 pr-10 sm:gap-14 sm:pr-14'>
              {AGENTS.map((agent) => (
                <li key={agent.name} className='flex items-center gap-3 text-[16px] leading-7 font-medium tracking-[-0.01em] whitespace-nowrap text-white/55 sm:text-[18px] transition-colors hover:text-white'>
                  <Logo name={agent.logo} size={22} />
                  {agent.name}
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
    </div>
  )
}

function Hero() {
  return (
    <section className='flex flex-col'>
      {/* The shader field is the background of the text only. */}
      <div className='gh-bleed relative flex flex-col items-center px-3 pt-12 pb-24 text-center sm:pt-20 sm:pb-28'>
        <AsciiField className='[--fade-from:58%]' />
        <div className='relative z-[2] flex flex-col items-center'>
          <Scrim />
          <h1 className='gh-display relative max-w-[760px] text-[42px] leading-[1.05] text-balance text-foreground sm:text-[58px] min-[64rem]:text-[68px]'>
            Control iPhones <br className='hidden sm:block' />
            with AI agents
          </h1>
          <Lead className='relative mt-5 max-w-[460px] text-[17px] text-balance'>
            Plug your iPhones into a Mac. Your agent reads the screen, taps and types like a person.
          </Lead>
          <div className='relative mt-8 flex flex-wrap items-center justify-center gap-3'>
            <SetupPromptButton />
            <ButtonLink href='#pricing' variant='secondary' className='h-12 px-5 text-[16px]'>See pricing</ButtonLink>
          </div>
          <p className='relative mt-5 text-[14px] leading-6 text-muted-foreground'>Free for one iPhone. No jailbreak, no app on the phone.</p>
        </div>
      </div>
      <Agents />
    </section>
  )
}

type Screen = 'home' | 'lock'

function PhoneScreen({ screen, wallpaper }: { screen: Screen; wallpaper: Wallpaper }) {
  return screen === 'home' ? <HomeScreen wallpaper={wallpaper} /> : <LockScreen wallpaper={wallpaper} />
}

/** The box of a tile's picture. Everything inside is placed in percent or in the units of this box,
 *  so the picture scales with its tile. */
const PICTURE = { width: 548, height: 440 }
const PICTURE_BOX = 'relative mx-auto aspect-[548/440] w-full max-w-[560px]'

/** Cloud iPhones from the back row to the front: center x, top and width in percent of the picture. */
const CLOUD_PHONES: { x: number; top: number; width: number; depth: 0 | 1 | 2; screen: Screen; wallpaper: Wallpaper }[] = [
  { x: 7.5, top: 9, width: 17, depth: 2, screen: 'lock', wallpaper: 'stone' },
  { x: 92.5, top: 9, width: 17, depth: 2, screen: 'home', wallpaper: 'slate' },
  { x: 25, top: 11, width: 25, depth: 1, screen: 'home', wallpaper: 'slate' },
  { x: 75, top: 11, width: 25, depth: 1, screen: 'lock', wallpaper: 'stone' },
  { x: 50, top: 14, width: 36, depth: 0, screen: 'home', wallpaper: 'graphite' },
]
const DEPTH = ['', 'gh-depth-1', 'gh-depth-2']

/** Mist the phones stand in: blurred patches, in percent of the picture. */
const MIST = [
  { left: -16, bottom: -4, width: 60, height: 34, alpha: 0.1 },
  { left: 54, bottom: 0, width: 62, height: 30, alpha: 0.09 },
  { left: 24, bottom: -10, width: 52, height: 30, alpha: 0.3 },
]

/** Rows of rented phones that fade into mist: the front one sharp, the ones behind dimmer and out of focus. */
function CloudVisual() {
  return (
    <div className='relative min-[64rem]:pt-20'>
      <div className='gh-fade overflow-hidden'>
        <div className={PICTURE_BOX}>
          {CLOUD_PHONES.map((phone, i) => (
            <div key={phone.x} className={cn('gh-float absolute', DEPTH[phone.depth])} style={{ left: `${phone.x - phone.width / 2}%`, top: `${phone.top}%`, width: `${phone.width}%`, '--i': i }}>
              <Phone label='A cloud iPhone' className='w-full'>
                <PhoneScreen screen={phone.screen} wallpaper={phone.wallpaper} />
              </Phone>
            </div>
          ))}
        </div>
      </div>
      {MIST.map((mist, i) => (
        <span key={mist.left} aria-hidden='true' className='gh-mist' style={{ left: `${mist.left}%`, bottom: `${mist.bottom}%`, width: `${mist.width}%`, height: `${mist.height}%`, '--a': mist.alpha, '--i': i }} />
      ))}
    </div>
  )
}

/** The virtual iPhone drawing, in PICTURE units: an open MacBook with a window of iPhones on its screen. */
const LAPTOP = { screen: { x: 38, y: 30, width: 472, height: 304 }, base: { x: 8, y: 334, width: 532, height: 13 } }
const VIRTUAL_PHONE = { width: 88, height: 184, top: 100 }
const VIRTUAL_PHONES: { x: number; screen: Screen; wallpaper: Wallpaper }[] = [
  { x: 71, screen: 'home', wallpaper: 'graphite' },
  { x: 177, screen: 'lock', wallpaper: 'slate' },
  { x: 283, screen: 'home', wallpaper: 'stone' },
]
/** The empty place where the next one is created. */
const NEXT_PHONE_X = 389

/** iPhones that run on a Mac: they are on its screen, with no cable and no phone on the desk. */
function VirtualVisual() {
  const { screen, base } = LAPTOP
  return (
    <div className='gh-desk relative px-5 pb-6 sm:px-8 min-[64rem]:py-10 min-[64rem]:pr-10 min-[64rem]:pl-0'>
      <div className={PICTURE_BOX}>
        <svg aria-hidden='true' viewBox={`0 0 ${PICTURE.width} ${PICTURE.height}`} fill='none' className='absolute inset-0 size-full'>
          <defs>
            <linearGradient id='gh-laptop-base' x1='0' x2='1' y1='0' y2='0'>
              <stop offset='0' stopColor='#6f6d67' />
              <stop offset='0.5' stopColor='#b0aea7' />
              <stop offset='1' stopColor='#6f6d67' />
            </linearGradient>
          </defs>
          <rect x={screen.x} y={screen.y} width={screen.width} height={screen.height} rx={16} fill='#0a0a0c' stroke='rgb(255 255 255 / 0.26)' />
          <rect x={screen.x + 9} y={screen.y + 9} width={screen.width - 18} height={screen.height - 18} rx={8} fill='#141417' />
          {[0, 1, 2].map((i) => <circle key={i} cx={screen.x + 25 + i * 13} cy={screen.y + 25} r={3.6} fill='rgb(255 255 255 / 0.18)' />)}
          <path d={`M${screen.x + 9} ${screen.y + 41}H${screen.x + screen.width - 9}`} stroke='rgb(255 255 255 / 0.07)' />
          <rect
            x={NEXT_PHONE_X} y={VIRTUAL_PHONE.top} width={VIRTUAL_PHONE.width} height={VIRTUAL_PHONE.height} rx={15}
            stroke='rgb(255 255 255 / 0.22)' strokeWidth={1.2} strokeDasharray='5 5'
          />
          <path
            d={`M${NEXT_PHONE_X + VIRTUAL_PHONE.width / 2 - 8} ${VIRTUAL_PHONE.top + VIRTUAL_PHONE.height / 2}h16m-8 -8v16`}
            stroke='rgb(255 255 255 / 0.55)' strokeWidth={1.6} strokeLinecap='round'
          />
          <path d={`M${base.x} ${base.y}h${base.width}v3a10 10 0 0 1 -10 10h${20 - base.width}a10 10 0 0 1 -10 -10z`} fill='url(#gh-laptop-base)' />
          <rect x={PICTURE.width / 2 - 38} y={base.y} width={76} height={5} rx={2.5} fill='#3a3936' />
        </svg>
        {VIRTUAL_PHONES.map((phone) => (
          <div
            key={phone.x}
            className='absolute'
            style={{
              left: `${(phone.x / PICTURE.width) * 100}%`,
              top: `${(VIRTUAL_PHONE.top / PICTURE.height) * 100}%`,
              width: `${(VIRTUAL_PHONE.width / PICTURE.width) * 100}%`,
            }}
          >
            <Phone label='A virtual iPhone on the screen of a Mac' className='w-full'>
              <PhoneScreen screen={phone.screen} wallpaper={phone.wallpaper} />
            </Phone>
          </div>
        ))}
        <p className='absolute inset-x-0 bottom-[7%] text-center text-[13px] leading-5 text-muted-foreground'>Apps, data and screens stay on your Mac.</p>
      </div>
    </div>
  )
}

/** The desk drawing, in PICTURE units: a Mac seen from the front and the iPhones plugged into it. */
const MAC = { screen: { x: 179, y: 268, width: 190, height: 120 }, base: { x: 151, y: 388, width: 246, height: 9 } }
const DESK_PHONE = { width: 85, height: 178 }
/** `port` is where the cable ends: a side of the Mac's base, or behind its screen (`behind`). */
type DeskPhone = { x: number; top: number; angle: number; port: [x: number, y: number]; behind: boolean; screen: Screen; wallpaper: Wallpaper }
const DESK_PHONES: DeskPhone[] = [
  { x: 62, top: 40, angle: -7, port: [MAC.base.x + 3, 392.5], behind: false, screen: 'home', wallpaper: 'stone' },
  { x: 190, top: 16, angle: -2.5, port: [232, MAC.screen.y + 2], behind: true, screen: 'lock', wallpaper: 'graphite' },
  { x: 358, top: 16, angle: 2.5, port: [316, MAC.screen.y + 2], behind: true, screen: 'home', wallpaper: 'slate' },
  { x: 486, top: 40, angle: 7, port: [MAC.base.x + MAC.base.width - 3, 392.5], behind: false, screen: 'lock', wallpaper: 'stone' },
]
/** The Mac app on the screen: one small picture per iPhone. */
const MAC_THUMBS = [197, 239, 281, 323]

/** A cable from the bottom of a phone to its port: it leaves along the phone, hangs, and comes in level (side port) or from above. */
function cablePath(phone: DeskPhone): string {
  const turn = (phone.angle * Math.PI) / 180
  const along = { x: -Math.sin(turn), y: Math.cos(turn) }
  const reach = DESK_PHONE.height / 2 - 3
  const start = { x: phone.x + along.x * reach, y: phone.top + DESK_PHONE.height / 2 + along.y * reach }
  const slack = phone.behind ? 56 : 70
  const [x, y] = phone.port
  const pull = phone.behind ? { x, y: y - 44 } : { x: x + (x < PICTURE.width / 2 ? -58 : 58), y }
  const point = (p: { x: number; y: number }) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`
  return `M${point(start)} C${point({ x: start.x + along.x * slack, y: start.y + along.y * slack })} ${point(pull)} ${x} ${y}`
}

/** Your iPhones on a desk, each on its cable to one Mac. A light runs along each cable to the Mac. */
function DeskVisual() {
  const { screen, base } = MAC
  return (
    <div className='gh-desk relative px-5 pb-6 sm:px-8 min-[64rem]:py-10 min-[64rem]:pr-0 min-[64rem]:pl-10'>
      <div className={PICTURE_BOX}>
        <svg aria-hidden='true' viewBox={`0 0 ${PICTURE.width} ${PICTURE.height}`} fill='none' className='absolute inset-0 size-full'>
          <defs>
            <linearGradient id='gh-mac-base' x1='0' x2='1' y1='0' y2='0'>
              <stop offset='0' stopColor='#6f6d67' />
              <stop offset='0.5' stopColor='#b0aea7' />
              <stop offset='1' stopColor='#6f6d67' />
            </linearGradient>
          </defs>
          {DESK_PHONES.map((phone, i) => (
            <g key={phone.x} strokeWidth={1.6} strokeLinecap='round'>
              <path d={cablePath(phone)} stroke='rgb(255 255 255 / 0.2)' />
              <path d={cablePath(phone)} pathLength={100} stroke='rgb(255 255 255 / 0.95)' className='gh-cable-pulse' style={{ '--i': i }} />
            </g>
          ))}
          <rect x={screen.x} y={screen.y} width={screen.width} height={screen.height} rx={9} fill='#0a0a0c' stroke='rgb(255 255 255 / 0.26)' />
          <rect x={screen.x + 6} y={screen.y + 6} width={screen.width - 12} height={screen.height - 12} rx={4} fill='#141417' />
          {MAC_THUMBS.map((x, i) => (
            <rect key={x} x={x} y={screen.y + 31} width={28} height={58} rx={6} stroke='rgb(255 255 255 / 0.2)' className='gh-thumb' style={{ '--i': i }} />
          ))}
          <rect x={base.x} y={base.y} width={base.width} height={base.height} rx={base.height / 2} fill='url(#gh-mac-base)' />
          <rect x={PICTURE.width / 2 - 20} y={base.y} width={40} height={3} rx={1.5} fill='#3a3936' />
        </svg>
        {DESK_PHONES.map((phone) => (
          <div
            key={phone.x}
            className='absolute'
            style={{
              left: `${((phone.x - DESK_PHONE.width / 2) / PICTURE.width) * 100}%`,
              top: `${(phone.top / PICTURE.height) * 100}%`,
              width: `${(DESK_PHONE.width / PICTURE.width) * 100}%`,
              transform: `rotate(${phone.angle}deg)`,
            }}
          >
            <Phone label='An iPhone connected to the Mac' className='w-full'>
              <PhoneScreen screen={phone.screen} wallpaper={phone.wallpaper} />
            </Phone>
          </div>
        ))}
        <p className='absolute inset-x-0 bottom-[1.5%] text-center text-[13px] leading-5 text-muted-foreground'>Screen over USB. Taps and keys over Bluetooth.</p>
      </div>
    </div>
  )
}

function Dim({ children }: { children: ReactNode }) {
  return <span className='text-white/40'>{children}</span>
}

/** The three ways in, as one listing. */
function CodeVisual() {
  return (
    <div className='flex h-full items-center px-5 pb-6 sm:px-8 sm:pb-8 min-[64rem]:py-10 min-[64rem]:pr-10 min-[64rem]:pl-0'>
      <div className='gh-window w-full overflow-hidden rounded-[18px]'>
        <pre className='m-0 overflow-x-auto bg-transparent px-5 py-5 font-mono text-[12.5px] leading-[22px] text-white/85 sm:px-7 sm:py-6'>
          <Dim># MCP</Dim>{'\n'}
          claude mcp add --transport http ghosthand \{'\n'}
          {'  '}{MCP_URL}{'\n\n'}
          <Dim># CLI</Dim>{'\n'}
          npx ghosthand acquire --reason "text Anna"   <Dim># studio:42</Dim>{'\n'}
          npx ghosthand tap -l studio:42 --text "Messages"{'\n'}
          npx ghosthand screentext -l studio:42{'\n\n'}
          <Dim># HTTP API</Dim>{'\n'}
          curl -H "Authorization: Bearer $GHOSTHAND_TOKEN" \{'\n'}
          {'  '}-H "content-type: application/json" \{'\n'}
          {'  '}-d '{'{"text":"Messages"}'}' \{'\n'}
          {'  '}"$GHOSTHAND_URL/v1/leases/studio:42/tap?screentext=true"
        </pre>
      </div>
    </div>
  )
}

/** Facts as small label and value pairs, two per row. */
function Facts({ rows }: { rows: [label: string, value: string][] }) {
  return (
    <dl className='m-0 grid grid-cols-2 gap-x-8 gap-y-5'>
      {rows.map(([label, value]) => (
        <div key={label} className='flex flex-col gap-0.5'>
          <dt className='text-[13px] leading-5 text-white/40'>{label}</dt>
          <dd className='m-0 text-[14.5px] leading-[22px] text-foreground/90'>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Badge({ children }: { children: ReactNode }) {
  return <span className='rounded-full border border-white/[0.14] px-2 py-0.5 text-[11.5px] leading-4 font-medium whitespace-nowrap text-white/70'>{children}</span>
}

/** A product as a soft tile: what it is, its facts and one link, with a picture beside the text
 *  (below it on narrow screens). `flip` puts the picture on the left, so stacked tiles zigzag.
 *  The text comes first for screen readers. */
function ProductTile({ id, title, badge, body, facts, link, visual, flip }: { id: string; title: string; badge?: string; body: string; facts: [string, string][]; link: ReactNode; visual: ReactNode; flip?: boolean }) {
  return (
    <div
      id={id}
      className={cn(
        'gh-tile relative flex scroll-mt-28 flex-col overflow-hidden rounded-[28px] min-[64rem]:grid',
        flip ? 'min-[64rem]:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]' : 'min-[64rem]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]',
      )}
    >
      <div className='relative z-[1] flex flex-1 flex-col gap-7 px-7 pt-8 pb-8 sm:px-10 sm:pt-10 sm:pb-10'>
        <div className='flex flex-col gap-2.5'>
          <div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
            <h3 className='gh-display text-[27px] leading-[1.15] text-foreground sm:text-[31px]'>{title}</h3>
            {badge ? <Badge>{badge}</Badge> : null}
          </div>
          <Lead>{body}</Lead>
        </div>
        <Facts rows={facts} />
        <div className='mt-auto pt-1'>{link}</div>
      </div>
      <div className={cn('min-w-0 min-[64rem]:self-center', flip && 'min-[64rem]:order-first')}>{visual}</div>
    </div>
  )
}

function Products({ cloudOpen }: { cloudOpen: boolean }) {
  return (
    <section id='phones' className='flex scroll-mt-28 flex-col gap-5 pt-20 min-[64rem]:pt-24'>
      <h2 className='sr-only'>Three kinds of iPhone, and the tools for them</h2>
      <ProductTile
        id='own'
        flip
        title='Your own iPhones'
        body='Plug iPhones into a Mac. Your agent uses them like you do.'
        facts={[
          ['You need', 'A Mac, a cable, Bluetooth'],
          ['On the phone', 'No jailbreak, no app'],
          ['On the Mac', 'No Xcode'],
          ['Price', `Free for one, $${PRO_PRICE_PER_MAC} per Mac`],
        ]}
        link={<ArrowLink href='/download'>Download for Mac</ArrowLink>}
        visual={<DeskVisual />}
      />
      <ProductTile
        id='virtual'
        title='Virtual iPhones'
        body='iPhones that run on your own Mac. Create one with a command. Your agent uses it like any other.'
        facts={[
          ['You need', 'A Mac with M3 or later'],
          ['On the desk', 'No phone, no cable'],
          ['Free trial', `${VIRTUAL_IPHONE_TRIAL_DAYS} days`],
          ['Price', `$${VIRTUAL_IPHONE_PRICE_PER_MAC} per Mac per month`],
        ]}
        link={<ArrowLink href='/docs/virtual-iphones'>How virtual iPhones work</ArrowLink>}
        visual={<VirtualVisual />}
      />
      <ProductTile
        id='cloud'
        flip
        title='Cloud iPhones'
        badge={cloudOpen ? undefined : INVITATION_ONLY}
        body='Real iOS in our cloud, reserved for you. No Mac, no cable.'
        facts={[
          ['You need', 'Only your agent'],
          ['Network', 'Mullvad VPN included'],
          ['Apps and data', 'Kept between sessions'],
          ['Price', `$${CLOUD_PHONE_PRICE} per iPhone per month`],
        ]}
        link={<ArrowLink href='#pricing'>{cloudOpen ? 'See pricing' : 'Hear when access opens'}</ArrowLink>}
        visual={<CloudVisual />}
      />
      <ProductTile
        id='developers'
        title='MCP, CLI and API'
        body='One CLI, one MCP server and one API for every iPhone, on all your Macs.'
        facts={[
          ['MCP', 'Remote, with OAuth'],
          ['CLI', 'macOS, Linux, Windows'],
          ['HTTP API', 'OpenAPI spec'],
          ['Screenshots', 'Sized for LLMs'],
        ]}
        link={<ArrowLink href='/docs/quickstart'>Read the docs</ArrowLink>}
        visual={<CodeVisual />}
      />
    </section>
  )
}

function FeatureCell({ title, children, visual, className }: { title: string; children: ReactNode; visual: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col bg-background', className)}>
      <div className='flex min-h-[200px] flex-1 items-center justify-center px-6 pt-8'>{visual}</div>
      <div className='flex flex-col gap-1 p-6 sm:p-7'>
        <h3 className='text-[16px] leading-6 font-medium tracking-[-0.01em] text-foreground'>{title}</h3>
        <p className='text-[15px] leading-[23px] text-muted-foreground'>{children}</p>
      </div>
    </div>
  )
}

const ACTIONS: { icon: IconName; title: string; body: string }[] = [
  { icon: 'scan-text', title: 'Read', body: 'A screenshot or the screen text.' },
  { icon: 'mouse-pointer-click', title: 'Tap', body: 'A point or a word.' },
  { icon: 'keyboard', title: 'Type', body: 'Text and keys.' },
  { icon: 'mouse', title: 'Scroll', body: 'Any list, any direction.' },
  { icon: 'clock', title: 'Wait', body: 'Until a word is on screen.' },
]

function ActionList() {
  return (
    <div className='flex w-full max-w-[340px] flex-col'>
      {ACTIONS.map((action, i) => (
        <div key={action.title} className='gh-spot flex items-start gap-3.5 rounded-[10px] px-3 py-3' style={{ '--i': i }}>
          <span className='mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] text-white/80'>
            <Icon name={action.icon} size={16} />
          </span>
          <span className='flex flex-col'>
            <span className='text-[15px] leading-6 font-medium text-white'>{action.title}</span>
            <span className='text-[14px] leading-5 text-white/55'>{action.body}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function Well({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('w-full max-w-[280px] rounded-[10px] border border-white/[0.09] bg-white/[0.02] px-4 py-3.5', className)}>{children}</div>
}

const OCR_LINES = [
  { text: 'Settings', x: 24, y: 62 },
  { text: 'Wi-Fi', x: 68, y: 214 },
  { text: 'Bluetooth', x: 68, y: 258 },
  { text: 'General', x: 68, y: 420 },
]

function OcrVisual() {
  return (
    <Well className='flex flex-col gap-1.5 font-mono text-[12.5px] leading-5'>
      <span className='text-white/40'>$ ghosthand screentext</span>
      {OCR_LINES.map((line, i) => (
        <span key={line.text} className='gh-chip flex items-center justify-between gap-3' style={{ '--i': i + 1 }}>
          <span className='text-white/90'>{line.text}</span>
          <span className='text-white/40'>x {line.x} y {line.y}</span>
        </span>
      ))}
    </Well>
  )
}

const SETTLE_STEPS = ['Input sent', 'Screen reacted', 'Screen stands still', 'Answer with the new screen']

function SettleVisual() {
  return (
    <Well className='flex flex-col gap-1.5 text-[13px] leading-5'>
      <span className='font-mono text-[12.5px] text-white/40'>$ ghosthand tap --text "Messages"</span>
      {SETTLE_STEPS.map((step, i) => (
        <span key={step} className='gh-chip flex items-center gap-2.5 text-white/85' style={{ '--i': i * 2 + 1 }}>
          <Icon name='check' size={13} strokeWidth={2.6} className='text-white/40' />
          {step}
        </span>
      ))}
    </Well>
  )
}

const TASK_COMMAND = 'task "open my TikTok likes"'

function TaskVisual() {
  return (
    <Well className='flex flex-col gap-1.5 font-mono text-[12.5px] leading-5'>
      <span className='flex text-white/90'>
        <span className='pr-[1ch] text-white/40'>$</span>
        <span className='gh-type' style={{ '--w': TASK_COMMAND.length + 'ch', '--n': TASK_COMMAND.length }}>{TASK_COMMAND}</span>
        <span className='gh-caret h-4 w-[2px] translate-y-0.5 bg-white/70' />
      </span>
      <span className='gh-chip text-white/45' style={{ '--i': 10 }}>tap "Profile" · tap "Liked"</span>
      <span className='gh-chip flex items-center gap-2 text-white/85' style={{ '--i': 13 }}>
        <Icon name='check' size={13} strokeWidth={2.6} className='text-white/40' />
        The Liked tab is open.
      </span>
    </Well>
  )
}

function LeaseVisual() {
  return (
    <div className='flex w-full max-w-[280px] flex-col gap-2'>
      <div className='flex items-center justify-between rounded-[10px] border border-white/[0.12] bg-white/[0.04] px-4 py-3'>
        <span className='flex items-center gap-2.5 text-[14px] font-medium text-foreground'>
          <span className='size-1.5 rounded-full bg-white/80' />
          Agent A
        </span>
        <span className='font-mono text-[12px] leading-none text-white/60'>studio:42</span>
      </div>
      <div className='flex items-center justify-between rounded-[10px] border border-dashed border-white/[0.14] px-4 py-3'>
        <span className='flex items-center gap-2.5 text-[14px] font-medium text-muted-foreground'>
          <span className='size-1.5 rounded-full bg-white/25' />
          Agent B
        </span>
        <span className='text-[12.5px] text-muted-foreground'>waits for its turn</span>
      </div>
    </div>
  )
}

/** Cells share hairlines: the grid gap shows the line color under them. */
const CELL_GRID = cn(FRAME, 'grid gap-px bg-(--gh-line)')

function Features() {
  return (
    <section id='features' className='flex scroll-mt-28 flex-col gap-12 pt-28 min-[64rem]:pt-36'>
      <Statement title='Eyes and hands for your agent.'>Read the screen, act, read the result.</Statement>
      <div className={cn(CELL_GRID, 'sm:grid-cols-2 min-[64rem]:grid-cols-3')}>
        <FeatureCell title='A simple loop' className='sm:col-span-2 min-[64rem]:col-span-1 min-[64rem]:row-span-2' visual={<ActionList />}>
          Five commands cover every app.
        </FeatureCell>
        <FeatureCell title='Reads the screen' visual={<OcrVisual />}>
          Text comes back with coordinates, so the agent taps words.
        </FeatureCell>
        <FeatureCell title='Waits for the screen' visual={<SettleVisual />}>
          Each action answers when the screen stands still. No sleeps.
        </FeatureCell>
        <FeatureCell title='Phone tasks' visual={<TaskVisual />}>
          Give a whole job in plain words.
        </FeatureCell>
        <FeatureCell title='One agent per iPhone' visual={<LeaseVisual />}>
          A lease gives one agent the phone. The others wait.
        </FeatureCell>
      </div>
    </section>
  )
}

const RUNS = [
  { video: 'demo-tiktok-upload', prompt: 'upload this video to tiktok' },
  { video: 'demo-tiktok-warmup', prompt: 'scroll tiktok and interact with funny videos' },
]

function Runs() {
  return (
    <section id='runs' className='flex scroll-mt-28 flex-col gap-12 pt-28 min-[64rem]:pt-36'>
      <VideoPlayback />
      <Statement title='Watch it work.'>Real agent runs, sped up.</Statement>
      <div className='grid gap-x-6 gap-y-12 min-[64rem]:grid-cols-2'>
        {RUNS.map((run) => (
          <figure key={run.video} className='m-0 flex flex-col gap-4'>
            <div className={cn(FRAME, 'bg-(--gh-surface)')}>
              <video
                src={`/assets/${run.video}.mp4`}
                poster={`/assets/${run.video}.jpg`}
                preload='none'
                controls
                muted
                playsInline
                width={1280}
                height={720}
                className='block aspect-video h-auto w-full'
              />
            </div>
            <figcaption className='font-mono text-[13.5px] leading-6 text-foreground'>
              <span className='text-white/40'>❯</span> {run.prompt}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  )
}

const DETAILS: { title: string; icon: IconName; body: string }[] = [
  { title: 'Unlock and lock', icon: 'lock', body: 'With the passcode, kept out of the agent context.' },
  { title: 'Files and photos', icon: 'folder-open', body: 'Push and pull them over USB.' },
  { title: 'Screen recording', icon: 'video', body: 'With sound, while the agent works.' },
  { title: 'A control plane', icon: 'layers', body: 'A Mac app shows every iPhone live.' },
  { title: 'From anywhere', icon: 'globe', body: 'Reach your Macs from any network, with no open port.' },
  { title: 'Read the source', icon: 'braces', body: 'Pro includes read access to the daemon source.' },
]

function Details() {
  return (
    <section className='flex flex-col gap-12 pt-28 min-[64rem]:pt-36'>
      <Statement title='More than taps.'>Everything else an agent needs on a real iPhone.</Statement>
      <div className={cn(CELL_GRID, 'sm:grid-cols-2 min-[64rem]:grid-cols-3')}>
        {DETAILS.map((item) => (
          <div key={item.title} className='flex flex-col gap-2 bg-background p-6 sm:p-7'>
            <Icon name={item.icon} size={18} className='mb-2 text-white/50' />
            <h3 className='text-[16px] leading-6 font-medium tracking-[-0.01em] text-foreground'>{item.title}</h3>
            <p className='text-[15px] leading-[23px] text-muted-foreground'>{item.body}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

const FREE_PLAN = ['Every core feature', 'CLI, MCP and HTTP API', `${FREE_TASKS_PER_MONTH} phone tasks per month`]
const PRO_PLAN = ['Unlimited iPhones per Mac', 'Unlimited phone tasks', 'Daemon source access']
const VIRTUAL_PLAN = ['iPhones that run on your Mac', 'Add-on for Free or Pro', 'Needs a Mac with M3 or later']
const CLOUD_PLAN = ['Real iOS, reserved for you', 'No Mac needed', 'Mullvad VPN included']
const INVITATION_ONLY = 'Invitation only'

function PlanList({ items }: { items: string[] }) {
  return (
    <ul className='m-0 flex list-none flex-col gap-3 p-0 text-[15px] leading-6 text-foreground/85'>
      {items.map((item) => (
        <li key={item} className='flex items-start gap-3'>
          <Icon name='check' size={16} strokeWidth={2.4} className='mt-1 text-white/40' />
          {item}
        </li>
      ))}
    </ul>
  )
}

/** One cell of the pricing grid: name, price for `per`, what it includes, then its call at the bottom. */
function Plan({ name, badge, price, period = 'per month', per, items, children }: { name: string; badge?: string; price: number; period?: string; per: string; items: string[]; children: ReactNode }) {
  return (
    <div className='flex min-w-0 flex-col gap-8 bg-background p-7 sm:p-8'>
      <div className='flex min-h-6 items-center gap-2.5'>
        <h3 className='text-[15px] leading-6 font-medium text-foreground'>{name}</h3>
        {badge ? <Badge>{badge}</Badge> : null}
      </div>
      <div className='flex flex-col gap-1.5'>
        <div className='flex items-baseline gap-2'>
          <span className='gh-display text-[52px] leading-none text-foreground'>${price}</span>
          <span className='text-[15px] text-muted-foreground'>{period}</span>
        </div>
        <p className='text-[15px] leading-6 text-muted-foreground'>{per}</p>
      </div>
      <PlanList items={items} />
      <div className='mt-auto flex flex-col items-start gap-3 pt-2'>{children}</div>
    </div>
  )
}

/** The line under a plan's button. Side by side, every note has room for two lines, so both buttons stay on one line. */
function PlanNote({ children }: { children: ReactNode }) {
  return <span className='text-[13px] leading-5 text-muted-foreground sm:min-h-10'>{children}</span>
}

const TEXT_LINK = 'text-foreground/85 underline decoration-white/25 underline-offset-4 hover:decoration-white/70'

function Pricing({ cloudOpen }: { cloudOpen: boolean }) {
  return (
    <section id='pricing' className='grid scroll-mt-28 gap-10 pt-28 min-[64rem]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] min-[64rem]:pt-36'>
      <div className='flex flex-col gap-5 self-start min-[64rem]:sticky min-[64rem]:top-28'>
        <SectionTitle>Free for one iPhone</SectionTitle>
        <Lead className='max-w-[400px]'>Pay when you add more. Pro is per Mac, with unlimited iPhones on each paid Mac.</Lead>
        <p className='text-[14px] leading-6 text-muted-foreground'>
          USD or EUR, billed monthly. Cancel anytime.{' '}
          <Link href='/docs/pricing' className={TEXT_LINK}>How plans work</Link>
        </p>
      </div>
      <div className={cn(CELL_GRID, 'self-start sm:grid-cols-2')}>
        <Plan name='Free' price={0} period='forever' per='1 iPhone of your own' items={FREE_PLAN}>
          <ButtonLink href='/download' variant='secondary'>Download for Mac</ButtonLink>
          <PlanNote>No card needed.</PlanNote>
        </Plan>
        <Plan name='Pro' price={PRO_PRICE_PER_MAC} per='Per Mac' items={PRO_PLAN}>
          <ButtonLink href='/subscribe' plain>Subscribe to Pro</ButtonLink>
          <PlanNote>You pick the number of Macs in Checkout.</PlanNote>
        </Plan>
        <Plan name='Virtual iPhones' badge={`${VIRTUAL_IPHONE_TRIAL_DAYS} days free`} price={VIRTUAL_IPHONE_PRICE_PER_MAC} per='Per Mac' items={VIRTUAL_PLAN}>
          <ButtonLink href='/virtual-iphones/subscribe' plain variant='secondary'>Start the free trial</ButtonLink>
          <PlanNote>Card needed. Cancel within {VIRTUAL_IPHONE_TRIAL_DAYS} days and pay nothing.</PlanNote>
        </Plan>
        <Plan name='Cloud iPhones' badge={cloudOpen ? undefined : INVITATION_ONLY} price={CLOUD_PHONE_PRICE} per='Per iPhone' items={CLOUD_PLAN}>
          {cloudOpen ? (
            <>
              <ButtonLink href='/cloud-phones/new' plain variant='secondary'>Rent a cloud iPhone</ButtonLink>
              <PlanNote>Each iPhone is its own subscription.</PlanNote>
            </>
          ) : (
            <>
              <CloudNoticeForm />
              <PlanNote>We email you when access opens. Invited? <a href='/cloud-phones/new' className={TEXT_LINK}>Rent a cloud iPhone</a></PlanNote>
            </>
          )}
        </Plan>
      </div>
    </section>
  )
}

const FAQ = [
  {
    q: 'What do I need for my own iPhones?',
    a: 'A Mac, a USB cable and Bluetooth. No jailbreak, no Xcode and no app on the phone.',
  },
  {
    q: 'What is a virtual iPhone?',
    a: 'An iPhone that runs on your own Mac, an M3 or later. It needs no cable, no Bluetooth and no phone on the desk. Your agent uses the same commands. Its App Store lists the apps we offer, not all of Apple\u2019s store.',
  },
  {
    q: 'How do I get a cloud iPhone?',
    a: 'Cloud iPhones are by invitation for now. Leave your email under Pricing and we write to you when access opens. An invited account rents one from the dashboard.',
  },
  {
    q: 'How does a cloud iPhone connect to the internet?',
    a: 'Through Mullvad VPN, included in the price. We do not promise that a given app or service accepts it.',
  },
  {
    q: 'Which agents does it work with?',
    a: 'Agents with a shell use the CLI: Claude Code, Codex, Cursor, OpenCode and others. The rest add ghosthand.dev/mcp as a remote MCP server.',
  },
  {
    q: 'Do I need to be near the Mac?',
    a: 'No. A signed-in Mac connects out to ghosthand.dev, so agents reach its iPhones from any network through the remote MCP, the CLI or the API. No port is opened on your network.',
  },
  {
    q: 'Do you store what is on my screen?',
    a: 'With the CLI on your Mac, the screen stays on that Mac. Remote MCP and API calls pass through ghosthand.dev. Phone tasks send the screen to the AI model and keep the task history for one day. The screen of a cloud iPhone always passes through our servers.',
  },
]

function Faq() {
  return (
    <section id='faq' className='grid scroll-mt-28 gap-10 pt-28 min-[64rem]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] min-[64rem]:pt-36'>
      <SectionTitle>Questions</SectionTitle>
      <div className='flex flex-col border-t border-(--gh-line)'>
        {FAQ.map((item) => (
          <details key={item.q} className='group border-b border-(--gh-line)'>
            <summary className='flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-[16px] leading-6 text-foreground outline-none focus-visible:text-white/70 [&::-webkit-details-marker]:hidden'>
              {item.q}
              <Icon name='plus' size={16} className='text-white/45 transition-transform duration-300 group-open:rotate-45' />
            </summary>
            <p className='max-w-[600px] pb-6 text-[15px] leading-6 text-muted-foreground'>{item.a}</p>
          </details>
        ))}
        <div className='pt-7'>
          <ArrowLink href='/docs/support'>More help</ArrowLink>
        </div>
      </div>
    </section>
  )
}

function Cta() {
  return (
    <section className='gh-bleed relative mt-16 flex flex-col items-center px-3 py-28 text-center min-[64rem]:py-32'>
      <AsciiField />
      <div className='relative z-[2] flex flex-col items-center gap-5'>
        <Scrim />
        <SectionTitle className='relative'>Give your agent a phone.</SectionTitle>
        <Lead className='relative max-w-[440px] text-balance'>Paste the setup prompt into your agent. It does the rest.</Lead>
        <div className='relative mt-2 flex flex-wrap items-center justify-center gap-3'>
          <SetupPromptButton />
          <ButtonLink href='/docs/quickstart' variant='secondary' className='h-12 px-5 text-[16px]'>Read the docs</ButtonLink>
        </div>
      </div>
    </section>
  )
}

export function LandingPage() {
  // Public sales only: the page is prerendered, so it cannot know who is invited.
  const sales: string = env.CLOUD_PHONE_SALES
  const cloudOpen = sales === 'open'
  return (
    <div className='landing not-prose mx-auto flex w-full flex-col text-foreground lg:max-w-(--grid-max-width)'>
      <Hero />
      <Products cloudOpen={cloudOpen} />
      <Features />
      <Runs />
      <Details />
      <Pricing cloudOpen={cloudOpen} />
      <Faq />
      <Cta />
    </div>
  )
}
