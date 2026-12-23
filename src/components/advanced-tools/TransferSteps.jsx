import { useLayoutEffect, useRef } from 'react'
import { Check } from '@phosphor-icons/react'
import { ToolSelect } from './ToolControls'

export function TransferSteps({ step }) {
  const steps = useRef(null)
  useLayoutEffect(() => {
    const parent = steps.current.closest('.nx-toolbox-view')
    if (parent) parent.scrollTop = 0
  }, [step])
  return (
    <ol className="nx-transfer-steps" ref={steps} aria-label="数据传输">
      {['配置连接', '选择对象', '检查与确认', '执行与结果'].map((title, index) => (
        <li
          key={title}
          aria-current={step === index ? 'step' : undefined}
          className={index < step ? 'done' : ''}
        >
          <span>{index < step ? <Check weight="bold" /> : index + 1}</span>
          {title}
        </li>
      ))}
    </ol>
  )
}

export function TablePicker({
  db,
  target = false,
  disabled,
  value = db.tableName,
  onChange = db.chooseTable,
}) {
  const options = db.tables.map(({ name }) => ({ label: name, value: name }))
  if (target) options.unshift({ value: '', label: '与源表同名' })
  return (
    <ToolSelect
      label={target ? '目标数据表' : '源数据表'}
      placeholder={options.length ? '选择数据表' : '暂无数据表'}
      value={value}
      options={options}
      disabled={disabled || !options.length}
      onChange={onChange}
    />
  )
}
