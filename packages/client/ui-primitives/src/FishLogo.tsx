import type { IconProps } from './icons/props.ts'

/** Square Angel mark geometry, also shared by entrance masks. */
export const FISH_LOGO_VIEWBOX = { width: 40, height: 40 }

/** Angel wing silhouette; legacy export name retained for existing consumers. */
export const FISH_LOGO_PATH = 'M8 29 14 15l4-2-4 12zm6 0L21 11l5-3-6 17zm7-1L29 9l4-2-5 16z'

/**
 * Render the Angel mark (legacy component name retained).
 * @param props.size - Square dimensions in px, default 24.
 * @param props.className - Extra layout class.
 * @returns Decorative mark; pair with a visible product name.
 */
export function FishLogo({ size = 24, className }: IconProps) {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#303bd9" />
      <path d={FISH_LOGO_PATH} fill="#fff" />
    </svg>
  )
}
