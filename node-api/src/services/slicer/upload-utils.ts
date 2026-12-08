import { BadRequest } from '@feathersjs/errors'
import type { HookContext } from '@feathersjs/feathers'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export interface ResolvedSlicerInput {
  inputPath: string
  originalFilename?: string
  isUploaded: boolean
  allUploadedPaths: string[]
}

function getFilePathProp(file: any): string | undefined {
  if (!file || typeof file !== 'object') return undefined
  const p = file.filepath || file.path || file.tempFilePath
  return typeof p === 'string' && p.length > 0 ? p : undefined
}

function getOriginalFilenameProp(file: any): string | undefined {
  if (!file || typeof file !== 'object') return undefined
  const name = file.originalFilename || file.name || file.filename
  return typeof name === 'string' && name.length > 0 ? name : undefined
}

export function getFilesContainer(params: any): Record<string, any> | undefined {
  return params?.koa?.request?.files ?? params?.files ?? params?.koa?.ctx?.request?.files
}

export function collectUploadedFilePaths(filesContainer: any): string[] {
  if (!filesContainer || typeof filesContainer !== 'object') return []
  const seen = new Set<string>()
  for (const val of Object.values(filesContainer)) {
    const items = Array.isArray(val) ? val : [val]
    for (const item of items) {
      const p = getFilePathProp(item)
      if (p) seen.add(p)
    }
  }
  return Array.from(seen)
}

export async function cleanupTempFiles(paths: Iterable<string | undefined | null>): Promise<void> {
  const unique = new Set<string>()
  for (const p of paths) {
    if (typeof p === 'string' && p.length > 0) unique.add(p)
  }
  await Promise.all(
    Array.from(unique).map(async p => {
      try {
        await fs.promises.unlink(p)
      } catch {
        // best-effort cleanup
      }
    })
  )
}

export function resolveSlicerInput(data: any, params: any): ResolvedSlicerInput {
  const reqField = typeof data?.field === 'string' && data.field.length > 0 ? data.field : 'file'
  const filesContainer = getFilesContainer(params)
  const allUploadedPaths = collectUploadedFilePaths(filesContainer)

  let fileObj: any | undefined
  if (filesContainer && typeof filesContainer === 'object') {
    fileObj = filesContainer[reqField] ?? filesContainer.file
    if (Array.isArray(fileObj)) fileObj = fileObj[0]
    if (!fileObj) {
      const first = Object.values(filesContainer)[0]
      fileObj = Array.isArray(first) ? first[0] : first
    }
  }

  const uploadedPath = getFilePathProp(fileObj)
  const isUploaded = Boolean(uploadedPath)
  const originalFilename = isUploaded ? getOriginalFilenameProp(fileObj) : undefined

  const providedFilePath =
    typeof data?.filePath === 'string' && data.filePath.length > 0 ? data.filePath : undefined

  let inputPath: string | undefined = isUploaded ? uploadedPath : providedFilePath

  if (!inputPath) {
    throw new BadRequest('Nenhum arquivo recebido. Envie um multipart field "file" ou informe "filePath".')
  }

  // Security: if filePath is provided directly (not from upload), restrict to canonical tmpdir
  if (!isUploaded) {
    let resolved: string
    try {
      resolved = fs.realpathSync(path.resolve(inputPath))
    } catch {
      throw new BadRequest('Input file not found or not accessible')
    }
    const tmpDir = fs.realpathSync(os.tmpdir())
    const prefix = tmpDir.endsWith(path.sep) ? tmpDir : tmpDir + path.sep
    if (!resolved.startsWith(prefix)) {
      throw new BadRequest('filePath must be within the temp directory or use multipart upload')
    }
    inputPath = resolved
  }

  try {
    const stat = fs.statSync(inputPath)
    if (!stat.isFile()) {
      throw new BadRequest('Input path is not a regular file')
    }
  } catch (err) {
    if (err instanceof BadRequest) throw err
    throw new BadRequest('Input file not found')
  }

  return {
    inputPath,
    originalFilename,
    isUploaded,
    allUploadedPaths
  }
}

export function isIgnoredOptionFromSet(ignoredKey: string, optionsKeys: Set<string>): boolean {
  if (optionsKeys.has(ignoredKey)) return true
  const baseKey = ignoredKey.split(' (')[0]
  return optionsKeys.has(baseKey)
}

export function createPreValidationHook(opts: { parseJson?: boolean; coercePlate?: boolean }) {
  return async (context: HookContext) => {
    const data: any = context.data ?? {}

    if (opts.parseJson) {
      if (typeof data.options === 'string') {
        try {
          data.options = JSON.parse(data.options)
        } catch {
          throw new BadRequest('Failed to parse "options" as JSON')
        }
      }
      if (typeof data.config === 'string') {
        try {
          data.config = JSON.parse(data.config)
        } catch {
          throw new BadRequest('Failed to parse "config" as JSON')
        }
      }
    }

    if (opts.coercePlate && data.plate != null && typeof data.plate === 'string') {
      const trimmed = data.plate.trim()
      if (trimmed !== '') {
        const n = Number(trimmed)
        if (Number.isFinite(n)) data.plate = n
      }
    }

    context.data = data
    return context
  }
}

export const cleanupMultipartOnErrorHook = async (context: HookContext) => {
  const filesContainer = getFilesContainer(context.params)
  const paths = collectUploadedFilePaths(filesContainer)
  if (paths.length > 0) {
    await cleanupTempFiles(paths)
  }
  return context
}
