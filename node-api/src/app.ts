// For more information about this file see https://dove.feathersjs.com/guides/cli/application.html
import { feathers } from '@feathersjs/feathers'
import configuration from '@feathersjs/configuration'
import { koa, rest, errorHandler, cors, serveStatic } from '@feathersjs/koa'
import { BadRequest, FeathersError, MethodNotAllowed, NotFound } from '@feathersjs/errors'
import koaBody from 'koa-body'

import { configurationValidator } from './configuration'
import type { Application } from './declarations'
import { logError } from './hooks/log-error'
import { services } from './services/index'
import loadOrca from './orca'
import { mediasPath } from './services/medias/medias.shared'
import { clearProfileCache } from './services/profiles/profiles.class'

import fs from 'node:fs'
import * as path from 'node:path'

const app: Application = koa(feathers())

function toFeathersHttpError(error: any): any {
  if (!error || typeof error !== 'object') {
    return new Error(String(error ?? 'Internal server error'))
  }
  if (error instanceof FeathersError) return error
  const status = Number(error?.status ?? error?.statusCode ?? error?.httpCode)
  if (!Number.isInteger(status) || status < 400 || status >= 600) {
    return error
  }
  const message = typeof error?.message === 'string' && error.message ? error.message : 'Request error'
  if (status === 400) return new BadRequest(message)
  if (status === 404) return new NotFound(message)
  if (status === 405) return new MethodNotAllowed(message)
  if (status === 413) {
    return new FeathersError(message, 'PayloadTooLarge', 413, 'payload-too-large', undefined)
  }
  if (status < 500) {
    return new FeathersError(message, 'HttpError', status, 'http-error', undefined)
  }
  return error
}

function collectUploadedPaths(files: unknown): string[] {
  if (!files || typeof files !== 'object') return []
  const paths: string[] = []
  for (const val of Object.values(files as Record<string, unknown>)) {
    const items = Array.isArray(val) ? val : [val]
    for (const item of items) {
      if (item && typeof item === 'object') {
        const fp = (item as any).filepath || (item as any).path || (item as any).tempFilePath
        if (typeof fp === 'string' && fp) paths.push(fp)
      }
    }
  }
  return paths
}

// Load our app configuration (see config/ folder)
app.configure(configuration(configurationValidator))

// Set up Koa middleware
app.use(cors({
  origin: (ctx) => {
    const origins = app.get('origins') ?? []
    const requestOrigin = ctx.get('Origin')
    return origins.includes(requestOrigin) ? requestOrigin : ''
  }
}))

app.use(errorHandler())
app.use(async (_ctx, next) => {
  try {
    await next()
  } catch (error) {
    throw toFeathersHttpError(error)
  }
})

app.use(koaBody({
  multipart: true,
  formidable: {
    keepExtensions: true,
    maxFileSize: 512 * 1024 * 1024,
    maxTotalFileSize: 512 * 1024 * 1024
  },
  jsonLimit: '10mb',
  formLimit: '10mb',
  textLimit: '10mb'
}))

// Mapear arquivos do koa-body para params (ctx.feathers) e limpar temporarios residuais
app.use(async (ctx, next) => {
  const files = ctx.request && (ctx.request as any).files
  if (files) {
    ;(ctx.feathers as any).files = files
  }
  try {
    return await next()
  } finally {
    const uploadedPaths = collectUploadedPaths(ctx.request && (ctx.request as any).files)
    await Promise.all(uploadedPaths.map(fp => fs.promises.unlink(fp).catch(() => {})))
  }
})

// add koa middleware for medias service
app.use(async (ctx, next) => {
  const prefix = '/' + mediasPath
  if ((ctx.path !== prefix && !ctx.path.startsWith(prefix + '/')) || ctx.method !== 'GET') {
    return next()
  }
  await next()
  const res =
    ctx.status < 400 &&
    ctx.body &&
    !Array.isArray(ctx.body) &&
    typeof (ctx.body as any).path === 'string'
      ? (ctx.body as any).path
      : null

  if (res && fs.existsSync(res)) {
    try {
      if (fs.statSync(res).isFile()) {
        const safeFilename = path.basename(res).replace(/["\r\n\\]/g, '_')
        ctx.set('Content-Type', 'application/octet-stream')
        ctx.set('Content-Disposition', `attachment; filename="${safeFilename}"`)
        ctx.body = fs.createReadStream(res)
        ctx.status = 200
        ctx.respond = true
      }
    } catch {}
  }
})

// Static files (homepage)
const publicDir = path.resolve(__dirname, '..', 'public')
if (fs.existsSync(publicDir)) {
  app.use(serveStatic(publicDir))
}

// Eagerly load the Orca addon at API startup and log the configuration
// eslint-disable-next-line @typescript-eslint/no-var-requires

loadOrca(app)

// Configure services and transports
app.configure(rest())

app.configure(services)

// Register hooks that run on all service methods
app.hooks({
  around: {
    all: [logError]
  },
  before: {},
  after: {},
  error: {}
})
// Register application setup and teardown hooks here
app.hooks({
  setup: [],
  teardown: [
    async () => {
      clearProfileCache()
    }
  ]
})

const baseTeardown = app.teardown.bind(app)
app.teardown = async (server?: any) => {
  if ((app as any).server && !(app as any).server.listening) {
    ;(app as any).server = undefined
  }
  const result = await baseTeardown(server)
  ;(app as any).server = undefined
  return result
}

export { app }
