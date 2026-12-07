import { useEffect, useState } from 'react'

export default function useFormValidation(
  errors: Record<string, boolean>,
  _form: string,
  active = true
) {
  const [attempted, setAttempted] = useState(false)
  useEffect(() => {
    if (!active) setAttempted(false)
  }, [active])
  const validate = () => {
    const hasError = Object.keys(errors).some((field) => errors[field])
    if (!hasError) {
      setAttempted(false)
      return true
    }
    setAttempted(true)
    return false
  }
  return {
    validate,
    invalid: (field: string) => attempted && !!errors[field],
  }
}
