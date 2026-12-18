import React, { useEffect, useState } from 'react'

interface NumInputProps {
  value: number
  min: number
  max: number
  fallback?: number
  allowDecimal?: boolean
  className?: string
  placeholder?: string
  ariaLabel?: string
  onChange: (val: number) => void
}

/**
 * 允许用户彻底清空输入框再重新输入数字，不会在删掉 "1" 的瞬间强行弹回 "1"；
 * 输入有效数值时实时同步，失焦时再自动规范到 [min, max]。
 */
export const NumInput: React.FC<NumInputProps> = ({
  value,
  min,
  max,
  fallback,
  allowDecimal = false,
  className = 'input',
  placeholder,
  ariaLabel,
  onChange,
}) => {
  const [text, setText] = useState(String(value))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) {
      setText(String(value))
    }
  }, [value, focused])

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value
    const pattern = allowDecimal ? /^\d*(\.\d*)?$/ : /^\d*$/
    if (!pattern.test(raw)) return
    setText(raw)
    if (raw === '' || raw === '.') return
    const num = allowDecimal ? parseFloat(raw) : parseInt(raw, 10)
    if (!Number.isNaN(num) && num >= min && num <= max) {
      onChange(num)
    }
  }

  function handleBlur() {
    setFocused(false)
    const trimmed = text.trim()
    let num = allowDecimal ? parseFloat(trimmed) : parseInt(trimmed, 10)
    if (Number.isNaN(num)) {
      num = fallback ?? min
    }
    num = Math.max(min, Math.min(max, num))
    if (!allowDecimal) num = Math.round(num)
    setText(String(num))
    if (num !== value) {
      onChange(num)
    }
  }

  return (
    <input
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      className={className}
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => setFocused(true)}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  )
}
