import { ArrowRight, ArrowsLeftRight, Plus } from '@phosphor-icons/react'
import logo from '../../assets/nexora.svg'
import { useTabStore } from '../../stores/useTabStore'
import { openSection, resourceSections, toolbox } from './navigation'

const welcomeSections = [
  ...resourceSections,
  { ...toolbox, description: '传输数据、对比表结构和查看 ER 图', action: '数据传输', actionIcon: ArrowsLeftRight }
]

export default function WelcomePage({ newActions }) {
  return (
    <section className="nx-welcome" aria-labelledby="nx-welcome-title">
      <div className="nx-welcome-content">
        <header>
          <img src={logo} alt="" draggable={false} />
          <h1 id="nx-welcome-title">欢迎使用 Nexora</h1>
        </header>
        <div className="nx-welcome-tools">
          {welcomeSections.map(({ key, label, icon: Icon, description, action, actionIcon: ActionIcon = Plus }) => (
            <div className="nx-welcome-tool" key={key}>
              <button type="button" className="nx-welcome-open" onClick={() => openSection(key)}>
                <span className="nx-welcome-icon">
                  <Icon />
                </span>
                <ArrowRight className="nx-welcome-arrow" aria-hidden="true" />
                <strong>{label}</strong>
                <span>{description}</span>
              </button>
              <button
                type="button"
                className="nx-welcome-new"
                onClick={() => {
                  if (key === toolbox.key) return useTabStore.getState().openTool('transfer')
                  openSection(key)
                  newActions[key]()
                }}
              >
                <ActionIcon />
                {action}
              </button>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
