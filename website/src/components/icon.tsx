import { cn } from '../lib/utils.ts'
import { ICONS, LOGOS, type IconName, type LogoName } from './icons.ts'

/** A lucide icon from icons.ts, sized by `size` (default the font size), colored by `currentColor`. */
export function Icon({ name, size = '1em', className, strokeWidth }: { name: IconName; size?: number | string; className?: string; strokeWidth?: number }) {
  const body = strokeWidth ? ICONS[name].replaceAll('stroke-width="2"', `stroke-width="${strokeWidth}"`) : ICONS[name]
  return <svg aria-hidden='true' viewBox='0 0 24 24' width={size} height={size} className={cn('inline-block shrink-0', className)} dangerouslySetInnerHTML={{ __html: body }} />
}

/** A brand logo from icons.ts, in one color: `currentColor`. */
export function Logo({ name, size = '1em', className }: { name: LogoName; size?: number | string; className?: string }) {
  return <svg aria-hidden='true' viewBox='0 0 24 24' width={size} height={size} fill='currentColor' className={cn('inline-block shrink-0', className)} dangerouslySetInnerHTML={{ __html: LOGOS[name] }} />
}
