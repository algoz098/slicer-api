// For more information about this file see https://dove.feathersjs.com/guides/cli/service.class.html#custom-services
import type { Id, NullableId, Params, ServiceInterface } from '@feathersjs/feathers'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'

import type { Application } from '../../../declarations'
import type { SlicerStl, SlicerStlData, SlicerStlPatch, SlicerStlQuery } from './stl.schema'
import { BadRequest } from '@feathersjs/errors'
import { sanitizeBblGcodeTemplates } from '../3mf/gcode-sanitizer'
import { withSilencedLogging } from '../logging-guard'
import { cleanupTempFiles, isIgnoredOptionFromSet, resolveSlicerInput } from '../upload-utils'

export type { SlicerStl, SlicerStlData, SlicerStlPatch, SlicerStlQuery }

export interface SlicerStlServiceOptions {
  app: Application
}

export interface SlicerStlParams extends Params<SlicerStlQuery> {}

const SUPPORTED_EXTENSIONS = new Set(['.stl', '.3mf', '.obj'])

// This is a skeleton for a custom service class. Remove or add the methods you need here
export class SlicerStlService<ServiceParams extends SlicerStlParams = SlicerStlParams>
  implements ServiceInterface<SlicerStl, SlicerStlData, ServiceParams, SlicerStlPatch>
{
  constructor(public options: SlicerStlServiceOptions) {}

  async find(_params?: ServiceParams): Promise<SlicerStl[]> {
    return []
  }

  async get(id: Id, _params?: ServiceParams): Promise<SlicerStl> {
    return {
      id: String(id),
      filename: undefined,
      outputPath: '',
      gcode: ''
    }
  }

  async create(data: SlicerStlData, params?: ServiceParams): Promise<SlicerStl>
  async create(data: SlicerStlData[], params?: ServiceParams): Promise<SlicerStl[]>
  async create(
    data: SlicerStlData | SlicerStlData[],
    params?: ServiceParams
  ): Promise<SlicerStl | SlicerStl[]> {
    if (Array.isArray(data)) {
      return Promise.all(data.map(current => this.create(current, params)))
    }

    // Access the shared addon instance configured by src/orca.ts
    const orcaAny = this.options.app.get('orca')
    if (!orcaAny) {
      throw new Error('OrcaSlicer addon not loaded')
    }

    const { inputPath, originalFilename, isUploaded, allUploadedPaths } = resolveSlicerInput(
      data,
      params
    )

    // Forca o caminho de saida para ser no diretorio temporario para seguranca
    // Ignora data.output enviado pelo usuario para evitar Arbitrary File Write
    const outputFilename = `orca-${randomUUID()}.gcode`
    const outPath = path.join(os.tmpdir(), outputFilename)

    let safeInputCopyPath: string | undefined
    let output: string | undefined
    let succeeded = false

    try {
      let effectiveInputPath = inputPath
      if (isUploaded) {
        const inputExt = path.extname(inputPath).toLowerCase()
        if (!SUPPORTED_EXTENSIONS.has(inputExt)) {
          const origExt = originalFilename ? path.extname(originalFilename).toLowerCase() : ''
          const ext = SUPPORTED_EXTENSIONS.has(origExt) ? origExt : '.stl'
          safeInputCopyPath = path.join(os.tmpdir(), `safe_input_${randomUUID()}${ext}`)
          fs.copyFileSync(inputPath, safeInputCopyPath)
          effectiveInputPath = safeInputCopyPath
        }
      }

      // NOTE: Nao carregamos vendors/profiles aqui.
      // O addon funciona em modo on-the-fly puro:
      // - A configuracao completa e passada via `options` em cada chamada de slice
      // - O addon usa FullPrintConfig::defaults() como fallback

      // Precedencia: options (explicit overrides) > config (base profile) > defaults
      const baseOptions = (data as any)?.options ?? {}
      const configOverrides = (data as any)?.config ?? {}

      const sanitizedConfig =
        Object.keys(configOverrides).length > 0
          ? sanitizeBblGcodeTemplates({ ...configOverrides })
          : configOverrides
      const sanitizedOptions =
        Object.keys(baseOptions).length > 0
          ? sanitizeBblGcodeTemplates({ ...baseOptions })
          : baseOptions

      // Guarda as chaves de options para validacao posterior
      const optionsKeys = new Set(Object.keys(baseOptions))

      // Executa fatiamento via N-API
      let ignoredOptions: string[] = []
      let estimatedTimeSec: number | undefined
      let filamentUsedGrams: number | undefined
      try {
        const res = await withSilencedLogging(orcaAny, () =>
          orcaAny.slice({
            input: effectiveInputPath,
            output: outPath,
            plate: data?.plate,
            profile: Object.keys(sanitizedConfig).length > 0 ? sanitizedConfig : undefined,
            options: Object.keys(sanitizedOptions).length > 0 ? sanitizedOptions : undefined,
            center: true,
            autoRealignIfNeeded: true
          })
        )
        output = res?.output
        ignoredOptions = res?.ignoredOptions ?? []
        estimatedTimeSec =
          typeof res?.estimatedTimeSec === 'number' &&
          Number.isFinite(res.estimatedTimeSec) &&
          res.estimatedTimeSec >= 0
            ? res.estimatedTimeSec
            : undefined
        filamentUsedGrams =
          typeof res?.filamentUsedGrams === 'number' &&
          Number.isFinite(res.filamentUsedGrams) &&
          res.filamentUsedGrams >= 0
            ? res.filamentUsedGrams
            : undefined
      } catch (err: any) {
        if (err instanceof BadRequest) throw err
        const rawMsg =
          err instanceof Error
            ? err.message
            : typeof err === 'string'
              ? err
              : String(err ?? '')
        const msg = rawMsg && rawMsg !== 'null' ? rawMsg : 'Slice failed'
        const lower = msg.toLowerCase()
        // SlicingErrors — erros do OrcaSlicer engine
        const knownSlicingErrorPatterns = [
          'slicing failed: errors',
          'slicing errors',
          'slicingerrors',
          'slicing_error',
          'empty initial layer',
          "can't be printed",
          'no object can be printed',
          'the print is empty',
          'no layers were detected',
          'levitating objects',
          'does not fit',
          'outside',
          'out of bounds'
        ]
        const isSlicingError = knownSlicingErrorPatterns.some(p => lower.includes(p))
        if (isSlicingError) {
          throw new BadRequest(msg, { code: 'SLICING_ERROR', originalError: msg })
        }
        if (
          lower.includes('unsupported file format') ||
          lower.includes('failed to load') ||
          lower.includes('failed to read') ||
          lower.includes('no objects found') ||
          lower.includes('no model loaded') ||
          lower.includes('stl file is empty') ||
          lower.includes('file is empty')
        ) {
          throw new BadRequest(msg, { code: 'INVALID_MODEL' })
        }
        if (
          lower.includes('unknown') ||
          lower.includes('invalid') ||
          lower.includes('unrecognized') ||
          lower.includes('failed to set')
        ) {
          throw new BadRequest(`Invalid override option(s): ${msg}`)
        }
        // Sempre propague um Error bem formado para evitar logs "error: undefined"
        throw new Error(msg || 'Slice failed')
      }

      // Verifica se alguma opcao de 'options' foi ignorada (erro 400)
      // Opcoes de 'config' sao ignoradas silenciosamente
      const ignoredFromOptions = ignoredOptions.filter((k: string) =>
        isIgnoredOptionFromSet(k, optionsKeys)
      )
      if (ignoredFromOptions.length > 0) {
        throw new BadRequest(`Invalid override option(s): unknown keys: ${ignoredFromOptions.join(', ')}`)
      }

      if (!output || !fs.existsSync(output)) {
        throw new Error('Falha ao gerar G-code')
      }

      const gcode = await fs.promises.readFile(output, 'utf8')
      succeeded = true

      return {
        id: randomUUID(),
        filename: originalFilename,
        outputPath: output,
        gcode,
        estimatedTimeSec,
        filamentUsedGrams
      }
    } finally {
      const toCleanup: Array<string | undefined> = [safeInputCopyPath, ...allUploadedPaths]
      if (!succeeded) {
        toCleanup.push(outPath)
        if (output && output !== outPath) toCleanup.push(output)
      }
      await cleanupTempFiles(toCleanup)
    }
  }

  // This method has to be added to the 'methods' option to make it available to clients
  async update(id: NullableId, _data: SlicerStlData, _params?: ServiceParams): Promise<SlicerStl> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: '',
      gcode: ''
    }
  }

  async patch(id: NullableId, _data: SlicerStlPatch, _params?: ServiceParams): Promise<SlicerStl> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: '',
      gcode: ''
    }
  }

  async remove(id: NullableId, _params?: ServiceParams): Promise<SlicerStl> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: '',
      gcode: ''
    }
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
