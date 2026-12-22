const labels = {
  production: { text: 'PROD', short: '生产', label: '生产环境', className: 'prod' },
  staging: { text: 'TEST', short: '测试', label: '测试环境', className: 'test' },
  development: { text: 'DEV', short: '开发', label: '开发环境', className: 'dev' }
}
export default function EnvironmentBadge({ environment, onFilter, localized = false }) {
  const item = labels[environment]
  if (!item) return null
  return (
    <span
      className={`connection-env-badge ${item.className}`}
      role="button"
      tabIndex={0}
      title={`${item.label}，点击筛选`}
      aria-label={`筛选${item.label}`}
      onClick={(event) => {
        event.stopPropagation()
        onFilter(environment)
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          onFilter(environment)
        }
      }}
    >
      {localized ? item.short : item.text}
    </span>
  )
}
