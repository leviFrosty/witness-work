let active = false

export function setDataProtectionActive(value: boolean): void {
  active = value
}

export function isDataProtectionActive(): boolean {
  return active
}
