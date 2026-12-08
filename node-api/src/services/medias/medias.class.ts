import type { Id, NullableId, Params, ServiceInterface } from '@feathersjs/feathers'
import type { Application } from '../../declarations'
import type { Medias, MediasData, MediasPatch, MediasQuery } from './medias.schema'

export type { Medias, MediasData, MediasPatch, MediasQuery }
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { BadRequest, NotFound, MethodNotAllowed } from '@feathersjs/errors'

export interface MediasServiceOptions {
  app: Application
}

export interface MediasParams extends Params<MediasQuery> {}

// This is a skeleton for a custom service class. Remove or add the methods you need here
export class MediasService<ServiceParams extends MediasParams = MediasParams>
  implements ServiceInterface<Medias, MediasData, ServiceParams, MediasPatch>
{
  constructor(public options: MediasServiceOptions) {}

  async find(_params?: ServiceParams): Promise<Medias[]> {
    const { path: reqPath } = _params?.query || {}
    if (typeof reqPath !== 'string' || !reqPath) throw new BadRequest('Missing query param: path')
    if (reqPath.includes('\0')) throw new BadRequest('Invalid query param: path')

    const safePath = path.resolve(reqPath)

    let realPath: string
    try {
      realPath = fs.realpathSync(safePath)
    } catch {
      throw new NotFound('File not found')
    }

    // Allowlist of directories
    const publicCfg = this.options.app.get('public') || 'public'
    const rawAllowedDirs = [
      os.tmpdir(),
      path.resolve(publicCfg),
      path.resolve('output_files') // Common output directory
    ]
    const allowedDirs = rawAllowedDirs.map(dir => {
      try {
        return fs.realpathSync(dir)
      } catch {
        return path.resolve(dir)
      }
    })

    const isAllowed = allowedDirs.some(dir => {
      const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep
      return realPath.startsWith(prefix)
    })

    if (!isAllowed) {
      // Log attempt?
      throw new BadRequest('Access denied: path not allowed')
    }

    let stat: fs.Stats
    try {
      stat = fs.statSync(realPath)
    } catch (err: any) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        throw new NotFound('File not found')
      }
      throw new BadRequest('File not accessible')
    }

    if (!stat.isFile()) {
      throw new BadRequest('Path is not a regular file')
    }

    // Return path and base64-encoded content so callers on different filesystems can
    // read the file without needing direct filesystem access to this server's /tmp.
    let content: Buffer
    try {
      content = fs.readFileSync(realPath)
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        throw new NotFound('File not found')
      }
      throw new BadRequest('Unable to read file')
    }
    return [{ path: realPath, data: content.toString('base64') }]
  }

  async get(id: Id, _params?: ServiceParams): Promise<Medias> {
    throw new MethodNotAllowed()
  }

  async create(data: MediasData, params?: ServiceParams): Promise<Medias>
  async create(data: MediasData[], params?: ServiceParams): Promise<Medias[]>
  async create(data: MediasData | MediasData[], params?: ServiceParams): Promise<Medias | Medias[]> {
    throw new MethodNotAllowed()
  }

  // This method has to be added to the 'methods' option to make it available to clients
  async update(id: NullableId, data: MediasData, _params?: ServiceParams): Promise<Medias> {
    throw new MethodNotAllowed()
  }

  async patch(id: NullableId, data: MediasPatch, _params?: ServiceParams): Promise<Medias> {
    throw new MethodNotAllowed()
  }

  async remove(id: NullableId, _params?: ServiceParams): Promise<Medias> {
    throw new MethodNotAllowed()
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
