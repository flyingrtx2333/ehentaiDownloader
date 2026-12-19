const logo = new URL('./assets/logo-mark.png', import.meta.url).href

type BrandProps = {
  subtitle?: string
  compact?: boolean
}

export default function Brand({ subtitle, compact = false }: BrandProps) {
  return (
    <div className={compact ? 'brand compact' : 'brand'}>
      <span className="brand-mark">
        <img className="brand-logo" src={logo} alt="Manga Desk" />
      </span>
      {!compact && (
        <div className="brand-copy">
          <b>Manga Desk</b>
          {subtitle && <span>{subtitle}</span>}
        </div>
      )}
    </div>
  )
}
