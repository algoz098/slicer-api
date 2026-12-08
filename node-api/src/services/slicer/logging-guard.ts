let silenceRefCount = 0

export async function withSilencedLogging(orca: any, fn: () => Promise<any>): Promise<any> {
  const canToggle = typeof orca?.setLoggingSilenced === 'function'
  if (silenceRefCount === 0 && canToggle) {
    orca.setLoggingSilenced(true)
  }
  silenceRefCount++
  try {
    return await fn()
  } finally {
    silenceRefCount = Math.max(0, silenceRefCount - 1)
    if (silenceRefCount === 0 && canToggle) {
      try {
        orca.setLoggingSilenced(false)
      } catch {
        // ignore restoration errors so original result/error is preserved
      }
    }
  }
}
