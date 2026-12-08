// For more information about this file see https://dove.feathersjs.com/guides/cli/service.class.html#custom-services
import type { Id, NullableId, Params, ServiceInterface } from '@feathersjs/feathers'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'

import type { Application } from '../../../declarations'
import type {
  SlicerModelInfo,
  SlicerModelInfoData,
  SlicerModelInfoPatch,
  SlicerModelInfoQuery
} from './model-info.schema'
import { BadRequest } from '@feathersjs/errors'
import { withSilencedLogging } from '../logging-guard'
import { cleanupTempFiles, resolveSlicerInput } from '../upload-utils'

export type { SlicerModelInfo, SlicerModelInfoData, SlicerModelInfoPatch, SlicerModelInfoQuery }

export interface SlicerModelInfoServiceOptions {
  app: Application
}

export interface SlicerModelInfoParams extends Params<SlicerModelInfoQuery> {}

export class SlicerModelInfoService<ServiceParams extends SlicerModelInfoParams = SlicerModelInfoParams>
  implements ServiceInterface<SlicerModelInfo, SlicerModelInfoData, ServiceParams, SlicerModelInfoPatch>
{
  constructor(public options: SlicerModelInfoServiceOptions) {}

  async find(_params?: ServiceParams): Promise<SlicerModelInfo[]> {
    return []
  }

  async get(id: Id, _params?: ServiceParams): Promise<SlicerModelInfo> {
    return {
      id: String(id),
      objectCount: 0,
      triangleCount: 0,
      volume: 0,
      boundingBox: '',
      isValid: false
    }
  }

  async create(data: SlicerModelInfoData, params?: ServiceParams): Promise<SlicerModelInfo>
  async create(data: SlicerModelInfoData[], params?: ServiceParams): Promise<SlicerModelInfo[]>
  async create(
    data: SlicerModelInfoData | SlicerModelInfoData[],
    params?: ServiceParams
  ): Promise<SlicerModelInfo | SlicerModelInfo[]> {
    if (Array.isArray(data)) {
      return Promise.all(data.map(current => this.create(current, params)))
    }

    const orca = this.options.app.get('orca')
    if (!orca) {
      throw new Error('OrcaSlicer addon not loaded')
    }

    const { inputPath, originalFilename, allUploadedPaths } = resolveSlicerInput(data, params)

    // Copy to safe temp path to ensure simple filename for the addon
    const origExt = originalFilename ? path.extname(originalFilename) : ''
    const pathExt = path.extname(inputPath)
    const ext = (origExt || pathExt || '.stl').toLowerCase()
    const safeInputPath = path.join(os.tmpdir(), `model-info-${randomUUID()}${ext}`)

    try {
      fs.copyFileSync(inputPath, safeInputPath)
      const info: any = await withSilencedLogging(orca, () => (orca as any).getModelInfo(safeInputPath))

      if (!info) {
        throw new Error('Model info retrieval returned no data')
      }

      const resolvedFilename =
        originalFilename || path.basename(inputPath) || (typeof info.filename === 'string' && info.filename) || undefined

      return {
        id: randomUUID(),
        filename: resolvedFilename,
        objectCount: info.objectCount ?? 0,
        triangleCount: info.triangleCount ?? 0,
        volume: info.volume ?? 0,
        boundingBox: info.boundingBox ?? '',
        isValid: info.isValid ?? true
      }
    } catch (err: any) {
      if (err instanceof BadRequest) throw err
      const rawMsg =
        err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '')
      const msg = rawMsg && rawMsg !== 'null' ? rawMsg : 'Model info retrieval failed'
      const lower = msg.toLowerCase()

      if (
        lower.includes('unsupported file format') ||
        lower.includes('failed to read') ||
        lower.includes('failed to load') ||
        lower.includes('empty') ||
        lower.includes('invalid') ||
        lower.includes('no objects') ||
        lower.includes('not found')
      ) {
        throw new BadRequest(msg, { code: 'INVALID_MODEL' })
      }
      throw new Error(msg)
    } finally {
      await cleanupTempFiles([safeInputPath, ...allUploadedPaths])
    }
  }

  async update(
    id: NullableId,
    _data: SlicerModelInfoData,
    _params?: ServiceParams
  ): Promise<SlicerModelInfo> {
    return {
      id: String(id ?? ''),
      objectCount: 0,
      triangleCount: 0,
      volume: 0,
      boundingBox: '',
      isValid: false
    }
  }

  async patch(
    id: NullableId,
    _data: SlicerModelInfoPatch,
    _params?: ServiceParams
  ): Promise<SlicerModelInfo> {
    return {
      id: String(id ?? ''),
      objectCount: 0,
      triangleCount: 0,
      volume: 0,
      boundingBox: '',
      isValid: false
    }
  }

  async remove(id: NullableId, _params?: ServiceParams): Promise<SlicerModelInfo> {
    return {
      id: String(id ?? ''),
      objectCount: 0,
      triangleCount: 0,
      volume: 0,
      boundingBox: '',
      isValid: false
    }
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
