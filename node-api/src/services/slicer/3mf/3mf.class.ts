// For more information about this file see https://dove.feathersjs.com/guides/cli/service.class.html#custom-services
import type { Id, NullableId, Params, ServiceInterface } from '@feathersjs/feathers'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { sanitizeBblGcodeTemplates } from './gcode-sanitizer'

import type { Application } from '../../../declarations'
import { logger } from '../../../logger'
import type { Slicer3Mf, Slicer3MfData, Slicer3MfPatch, Slicer3MfQuery } from './3mf.schema'
import { BadRequest } from '@feathersjs/errors'
import { withSilencedLogging } from '../logging-guard'
import { cleanupTempFiles, isIgnoredOptionFromSet, resolveSlicerInput } from '../upload-utils'

export type { Slicer3Mf, Slicer3MfData, Slicer3MfPatch, Slicer3MfQuery }

// Profile settings passed to OrcaSlicer. It is essentially a dynamic
// key/value map coming from 3MF metadata, but we explicitly model the
// fields we touch below to keep TypeScript happy without perder
// informações.
type ProfileSettings = {
  curr_bed_type: string
  flush_volumes_matrix?: unknown
  filament_colour?: unknown
  flush_multiplier?: unknown
} & Record<string, unknown>

export interface Slicer3MfServiceOptions {
  app: Application
}

export interface Slicer3MfParams extends Params<Slicer3MfQuery> {}

function countListItems(value: unknown, defaultCount: number): number {
  if (Array.isArray(value)) return value.length
  if (typeof value === 'string') {
    const parts = value.split(/[,;]/).filter(s => s.trim().length > 0)
    return parts.length > 0 ? parts.length : defaultCount
  }
  return defaultCount
}

export class Slicer3MfService<ServiceParams extends Slicer3MfParams = Slicer3MfParams>
  implements ServiceInterface<Slicer3Mf, Slicer3MfData, ServiceParams, Slicer3MfPatch>
{
  constructor(public options: Slicer3MfServiceOptions) {}

  async find(_params?: ServiceParams): Promise<Slicer3Mf[]> {
    return []
  }

  async get(id: Id, _params?: ServiceParams): Promise<Slicer3Mf> {
    return {
      id: String(id),
      filename: undefined,
      outputPath: ''
    }
  }

  async create(data: Slicer3MfData, params?: ServiceParams): Promise<Slicer3Mf>
  async create(data: Slicer3MfData[], params?: ServiceParams): Promise<Slicer3Mf[]>
  async create(
    data: Slicer3MfData | Slicer3MfData[],
    params?: ServiceParams
  ): Promise<Slicer3Mf | Slicer3Mf[]> {
    if (Array.isArray(data)) {
      return Promise.all(data.map(current => this.create(current, params)))
    }

    const orca = this.options.app.get('orca')
    if (!orca) {
      throw new Error('OrcaSlicer addon not loaded')
    }

    const { options } = data ?? { options: {} }
    const resolvedInput = resolveSlicerInput(data, params)
    const { inputPath, originalFilename, allUploadedPaths } = resolvedInput

    const MAX_3MF_SIZE = 512 * 1024 * 1024 // 512 MB

    // Força o caminho de saída para ser no diretório temporário para segurança
    // Ignora data.output enviado pelo usuário para evitar Arbitrary File Write
    const outputFilename = `orca-${randomUUID()}.gcode.3mf`
    const outPath = path.join(os.tmpdir(), outputFilename)
    const safeInputPath = path.join(os.tmpdir(), `safe_input_${randomUUID()}.3mf`)

    let output: string | undefined
    let succeeded = false

    try {
      // Read file once, then validate size from the buffer (eliminates TOCTOU window)
      // Validate input file is a valid ZIP/3MF
      try {
        const fileContent = fs.readFileSync(inputPath)
        logger.debug(`[3MF] Input file: ${inputPath}, Size: ${fileContent.length} bytes`)
        if (fileContent.length === 0) {
          throw new BadRequest('Input file is empty')
        }
        if (fileContent.length > MAX_3MF_SIZE) {
          throw new BadRequest(
            `3MF file too large: ${fileContent.length} bytes. Maximum allowed: ${MAX_3MF_SIZE} bytes`
          )
        }
        const zip = await JSZip.loadAsync(fileContent)
        logger.debug('[3MF] Input file is a valid ZIP. Contents:')
        const files = Object.keys(zip.files)

        const MAX_ZIP_ENTRIES = 10000
        if (files.length > MAX_ZIP_ENTRIES) {
          throw new BadRequest(
            `3MF contains too many files: ${files.length}. Maximum allowed: ${MAX_ZIP_ENTRIES}`
          )
        }

        if (files.length === 0) {
          throw new BadRequest('Invalid 3MF file: archive is empty')
        }

        for (const f of files) {
          const fileData = zip.files[f]
          // Log size for .model files or config
          if (f.endsWith('.model') || f.endsWith('.config')) {
            const internalData = (fileData as any)._data
            logger.debug(`  - ${f} (Compressed: ${internalData?.compressedSize ?? 'unknown'} bytes)`)
            if (internalData?.uncompressedSize === 0) {
              logger.warn(`[3MF] WARNING: Internal file ${f} is empty!`)
            }
          } else {
            logger.debug(`  - ${f}`)
          }
        }
      } catch (err: any) {
        if (err instanceof BadRequest) throw err
        logger.error('[3MF] Input file is NOT a valid ZIP: %s', err?.message ?? String(err))
        throw new BadRequest('Invalid 3MF file: not a valid ZIP archive')
      }

      // NOTE: Nao carregamos vendors/profiles aqui.
      // O addon funciona em modo on-the-fly puro:
      // - A configuracao completa e passada via `options` em cada chamada de slice
      // - O addon usa FullPrintConfig::defaults() como fallback
      logger.debug('[3MF] On-the-fly mode - configuration passed via options')

      let usedOptions: string[] | undefined
      let ignoredOptions: string[] | undefined
      let estimatedTimeSec: number | undefined
      let filamentUsedGrams: number | undefined

      // Precedência correta:
      //   config (perfil base on-the-fly)  <  3MF (mesa/objeto)  <  options (overrides explícitos)
      // O campo `profile` é aplicado antes de carregar o 3MF; o 3MF sobrescreve o perfil.
      // O campo `options` é aplicado depois do 3MF com prioridade máxima.
      const configOverrides: Record<string, unknown> = (data as any)?.config ?? {}
      const profileSettings: ProfileSettings = {
        ...configOverrides,
        curr_bed_type:
          typeof configOverrides.curr_bed_type === 'string' && configOverrides.curr_bed_type.length > 0
            ? configOverrides.curr_bed_type
            : 'High Temp Plate'
      }
      const baseOptions = { ...options }

      // Sanitize BBL-proprietary G-code template variables before passing to OrcaSlicer.
      const sanitizedProfile = sanitizeBblGcodeTemplates({ ...profileSettings })
      const sanitizedOptions =
        Object.keys(baseOptions).length > 0
          ? sanitizeBblGcodeTemplates({ ...baseOptions })
          : baseOptions

      // Remove flush_volumes_matrix from profile if it doesn't match the filament count
      if (sanitizedProfile.flush_volumes_matrix != null) {
        const filamentCount = countListItems(sanitizedProfile.filament_colour, 1)
        const headsCount = countListItems(sanitizedProfile.flush_multiplier, 1)
        const expectedSize = filamentCount * filamentCount * headsCount
        const actualSize = Array.isArray(sanitizedProfile.flush_volumes_matrix)
          ? sanitizedProfile.flush_volumes_matrix.length
          : typeof sanitizedProfile.flush_volumes_matrix === 'string'
            ? sanitizedProfile.flush_volumes_matrix.split(/[,;]/).filter(s => s.trim().length > 0).length
            : 0
        if (actualSize !== expectedSize) {
          logger.debug(
            `[3MF] Removing inconsistent flush_volumes_matrix: expected=${expectedSize}, actual=${actualSize}`
          )
          delete sanitizedProfile.flush_volumes_matrix
        }
      }

      // Guarda as chaves de options (overrides explícitos) para validação posterior
      const optionsKeys = new Set(Object.keys(options ?? {}))

      // Create a safe copy of the input file to ensure access and simple path
      fs.copyFileSync(inputPath, safeInputPath)
      logger.debug(
        `[3MF] Copied input to safe path: ${safeInputPath} (Size: ${fs.statSync(safeInputPath).size})`
      )

      if (allUploadedPaths.length > 0) {
        await cleanupTempFiles(allUploadedPaths)
      }

      try {
        const res = await withSilencedLogging(orca, () =>
          orca.slice({
            input: safeInputPath,
            output: outPath,
            plate: data?.plate,
            profile: sanitizedProfile,
            options: Object.keys(sanitizedOptions).length > 0 ? sanitizedOptions : undefined,
            center: true,
            autoRealignIfNeeded: true
          })
        )
        output = res?.output

        usedOptions = (res as any)?.usedOptions
        ignoredOptions = (res as any)?.ignoredOptions
        estimatedTimeSec =
          typeof (res as any)?.estimatedTimeSec === 'number' &&
          Number.isFinite((res as any).estimatedTimeSec) &&
          (res as any).estimatedTimeSec >= 0
            ? (res as any).estimatedTimeSec
            : undefined
        filamentUsedGrams =
          typeof (res as any)?.filamentUsedGrams === 'number' &&
          Number.isFinite((res as any).filamentUsedGrams) &&
          (res as any).filamentUsedGrams >= 0
            ? (res as any).filamentUsedGrams
            : undefined
      } catch (err: any) {
        // 1. Log everything we know about the error for debugging
        const errObj =
          err instanceof Error
            ? err
            : typeof err === 'string'
              ? new Error(err)
              : new Error(String(err ?? 'Slice failed'))
        const msg = errObj.message && errObj.message !== 'null' ? errObj.message : 'Slice failed'
        const details = String((err as any)?.errorDetails || (err as any)?.error_details || '')
        logger.error(
          '[3MF] Slice failed. input=%s plate=%s msg="%s" details="%s"',
          safeInputPath,
          data?.plate ?? 'all',
          msg,
          details
        )
        if (err?.stack) logger.error('[3MF] Stack: %s', err.stack)

        const lower = msg.toLowerCase()

        // 2. Erro de elementos fora da area de impressao
        if (
          lower.includes('outside') ||
          lower.includes('out of bounds') ||
          lower.includes('does not fit')
        ) {
          throw new BadRequest(msg, { code: 'OBJECTS_OUT_OF_BOUNDS' })
        }

        // 3. SlicingErrors — erros lancados por SlicingError/SlicingErrors do OrcaSlicer.
        //    Agora o addon extrai as mensagens reais via reinterpret_cast do layout em memoria
        //    (contorno para duplicacao de typeinfo entre liblibslic3r.a e orcacli_core).
        //    Padroes conhecidos (GCode.cpp, Print.cpp, PrintObjectSlice.cpp):
        //    - "One object has empty initial layer and can't be printed..."
        //    - "No object can be printed. Maybe too small"
        //    - "The print is empty. The model is not printable with current print settings."
        //    - "No layers were detected..."
        //    - "Levitating objects cannot be printed without supports."
        //    Formato antigo (antes do fix): "Slicing failed: Errors"
        //    Ver docs/bugs/2026-06-06-slicing-error-propagation.md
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
          'levitating objects'
        ]
        const isSlicingError = knownSlicingErrorPatterns.some(
          p => lower.includes(p) || details.toLowerCase().includes(p)
        )
        if (isSlicingError) {
          const hint = data?.plate ? `plate #${data.plate}` : 'the model'
          logger.warn('[3MF] Slicing error for %s: %s', hint, msg)
          throw new BadRequest(msg, { code: 'SLICING_ERROR', originalError: msg })
        }

        // 4. Modelo invalido / sem objetos / formato nao suportado
        if (
          lower.includes('unsupported file format') ||
          lower.includes('failed to load') ||
          lower.includes('failed to read') ||
          lower.includes('no objects found') ||
          lower.includes('no model loaded') ||
          lower.includes('stl file is empty')
        ) {
          throw new BadRequest(msg, { code: 'INVALID_MODEL' })
        }

        // 5. Overrides invalidas
        if (
          lower.includes('unknown') ||
          lower.includes('invalid') ||
          lower.includes('unrecognized') ||
          lower.includes('failed to set')
        ) {
          throw new BadRequest(`Invalid override option(s): ${msg}`)
        }

        // 6. Falha na exportacao do gcode
        if (lower.includes('g-code export failed') || lower.includes('gcode export failed')) {
          throw new BadRequest(
            `O OrcaSlicer concluiu o calculo mas falhou ao exportar o G-code. ` +
              `Pode ser problema de permissao de escrita em disco ou falta de espaco em ${os.tmpdir()}.`,
            { code: 'GCODE_EXPORT_FAILED' }
          )
        }

        // 7. Arquivo gerado muito pequeno (provavelmente vazio)
        if (lower.includes('too small') || lower.includes('file size')) {
          throw new BadRequest(
            `O G-code gerado e muito pequeno (${msg}). O slicing pode ter produzido um resultado vazio.`,
            { code: 'GCODE_FILE_TOO_SMALL' }
          )
        }

        // 8. Sempre lancar uma instancia Error propria para evitar "error: undefined" nos logs
        throw new Error(msg || 'Slice failed')
      }

      // Verifica se alguma opcao de 'options' foi ignorada (erro 400)
      // Opcoes de 'config' sao ignoradas silenciosamente
      const ignoredFromOptions = (ignoredOptions ?? []).filter((k: string) =>
        isIgnoredOptionFromSet(k, optionsKeys)
      )
      if (ignoredFromOptions.length > 0) {
        throw new BadRequest(`Invalid override option(s): unknown keys: ${ignoredFromOptions.join(', ')}`)
      }

      // Garante existência do arquivo antes de responder.
      if (!output || !fs.existsSync(output)) {
        throw new Error('Falha ao gerar .gcode.3mf')
      }

      const content = await fs.promises.readFile(output)

      // Validação defensiva: .3mf deve ser um ZIP válido com pelo menos um G-code embutido.
      // Isso evita retornar arquivos inválidos quando um binário antigo do addon exporta
      // G-code puro com extensão .3mf.
      try {
        const zip = await JSZip.loadAsync(content)
        const fileNames = Object.keys(zip.files)
        const hasEmbeddedGcode = fileNames.some(
          name => /(^|\/)Metadata\/.+\.gcode$/i.test(name) || /\.gcode$/i.test(name)
        )
        if (!hasEmbeddedGcode) {
          throw new Error('3MF sem G-code embutido (Metadata/*.gcode não encontrado)')
        }
      } catch (zipErr: any) {
        const details = String(zipErr?.message ?? zipErr ?? 'erro desconhecido')
        throw new Error(
          `3MF inválido gerado pelo addon: ${details}. ` +
            'Verifique se o runtime está carregando o binário local atualizado do OrcaSlicerAddon.'
        )
      }

      succeeded = true

      return {
        id: randomUUID(),
        filename: originalFilename,
        outputPath: output,
        contentType: 'model/3mf',
        size: content.length,
        dataBase64: content.toString('base64'),
        usedOptions,
        ignoredOptions,
        estimatedTimeSec,
        filamentUsedGrams
      }
    } finally {
      const toCleanup: Array<string | undefined> = [safeInputPath, ...allUploadedPaths]
      if (!succeeded) {
        toCleanup.push(outPath)
        if (output && output !== outPath) toCleanup.push(output)
      }
      await cleanupTempFiles(toCleanup)
    }
  }

  async update(id: NullableId, _data: Slicer3MfData, _params?: ServiceParams): Promise<Slicer3Mf> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: ''
    }
  }

  async patch(id: NullableId, _data: Slicer3MfPatch, _params?: ServiceParams): Promise<Slicer3Mf> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: ''
    }
  }

  async remove(id: NullableId, _params?: ServiceParams): Promise<Slicer3Mf> {
    return {
      id: String(id ?? ''),
      filename: undefined,
      outputPath: ''
    }
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
