// For more information about this file see https://dove.feathersjs.com/guides/cli/log-error.html
import type { HookContext, NextFunction } from '../declarations'
import { logger } from '../logger'

export const logError = async (context: HookContext, next: NextFunction) => {
  try {
    await next()
  } catch (error: any) {
    logger.error(error?.stack || error?.message || String(error))

    if (error && typeof error === 'object' && 'data' in error && error.data) {
      logger.error('Error data: %O', error.data)
    }

    throw error
  }
}
