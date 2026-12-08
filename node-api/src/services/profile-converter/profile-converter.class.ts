// For more information about this file see https://dove.feathersjs.com/guides/cli/service.class.html#custom-services
import type { Id, NullableId, Params, ServiceInterface } from '@feathersjs/feathers'
import { BadRequest } from '@feathersjs/errors'
import * as fs from 'node:fs/promises'
import * as fssync from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

import type { Application } from '../../declarations'
import { resolveProfileConfig, type ProfileType } from '../profiles/profiles.class'
import type {
  ProfileConverter,
  ProfileConverterData,
  ProfileConverterPatch,
  ProfileConverterQuery
} from './profile-converter.schema'

export type { ProfileConverter, ProfileConverterData, ProfileConverterPatch, ProfileConverterQuery }

export interface ProfileConverterServiceOptions {
  app: Application
}

export interface ProfileConverterParams extends Params<ProfileConverterQuery> {}

const PRESET_METADATA_KEYS = new Set([
  'name',
  'version',
  'force_update',
  'description',
  'inherits',
  'from',
  'is_custom_defined',
  'instantiation',
  'setting_id',
  'type',
  'include'
])

const SUPPORTED_ARCHIVE_EXTS = new Set(['.zip', '.orca', '.orca_profile', '.orca_printer', '.orca_filament'])
const MAX_BASE64_ZIP_CHARS = 10_000_000

// Helpers
function isLikelyBase64Zip(s: string): boolean {
  if (!s || typeof s !== 'string') return false
  return s.startsWith('UEsDB')
}

function isFilePath(s: string): boolean {
  if (typeof s !== 'string') return false
  return /[\\/]/.test(s) || /\.(json|ini|zip|orca|orca_profile|orca_printer|orca_filament)$/i.test(s)
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function safeRealpath(target: string): string | null {
  try {
    return fssync.realpathSync(target)
  } catch {
    return null
  }
}

function isInsideDir(targetReal: string, baseReal: string): boolean {
  const prefix = baseReal.endsWith(path.sep) ? baseReal : baseReal + path.sep
  return targetReal.startsWith(prefix)
}

function parseJsonObject(text: string, errorMessage: string): Record<string, any> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new BadRequest(errorMessage)
  }
  if (!isPlainObject(parsed)) {
    throw new BadRequest('Preset must be a JSON object')
  }
  return parsed
}

function coerceValue(v: unknown): string | number | boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) {
    if (v.length === 0) return ''
    if (v.length === 1) return coerceValue(v[0])
    return v.map(item => (item && typeof item === 'object' ? JSON.stringify(item) : String(item ?? ''))).join(',')
  }
  const s = String(v)
  // Try boolean
  if (/^(true|false)$/i.test(s)) return /^true$/i.test(s)
  // Try number (int/float), avoid turning IDs with leading zeros into numbers
  // Reject strings like "007", "00123" that are IDs, not numbers
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n)) return n
  }
  return s
}

function flattenPreset(obj: Record<string, any>): Record<string, string | number | boolean> {
  if (!isPlainObject(obj)) {
    throw new BadRequest('Preset must be a JSON object')
  }
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(obj)) {
    // Skip common metadata keys that are not slicer config parameters
    if (PRESET_METADATA_KEYS.has(k)) continue
    // Many Orca JSONs store values as arrays. Flatten sensibly.
    if (Array.isArray(v)) {
      if (v.length === 0) continue
      out[k] = coerceValue(v)
    } else if (v && typeof v === 'object') {
      // Nested objects are uncommon in preset JSON; keep as JSON string if present
      out[k] = JSON.stringify(v)
    } else {
      out[k] = coerceValue(v)
    }
  }
  return out
}

function tryRequireJsZip(): any {
  // Try to resolve explicitly to avoid path quirks and normalize default export
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const req = require as any
    const resolved = req.resolve('jszip')
    const mod = req(resolved)
    return (mod && (mod.default || mod)) || null
  } catch {
    try {
      // Fallback: direct require without resolve
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require('jszip')
      return (mod && (mod.default || mod)) || null
    } catch {
      return null
    }
  }
}

function resolveZipEntry(zip: any, refPath: string): any | null {
  const norm = refPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '')
  if (!norm || norm.split('/').includes('..')) return null
  const entry = zip.files[norm] || zip.files[`./${norm}`]
  return entry && !entry.dir ? entry : null
}

async function loadJsonFromZipBuffer(
  buf: Uint8Array,
  kind: 'printer' | 'filament' | 'process'
): Promise<Record<string, any>> {
  const JSZip = tryRequireJsZip()
  if (!JSZip) {
    throw new BadRequest(
      'ZIP parsing requires the jszip package in the runtime. Please ensure jszip is installed in the container (npm install jszip).'
    )
  }

  const MAX_DECOMPRESSED_SIZE = 50 * 1024 * 1024
  const MAX_ENTRIES = 100

  let zip: any
  try {
    zip = await JSZip.loadAsync(buf)
  } catch {
    throw new BadRequest('Invalid or corrupt ZIP/.orca archive')
  }

  const allFiles = Object.values(zip.files) as any[]
  if (allFiles.length > MAX_ENTRIES) {
    throw new BadRequest('ZIP contains too many entries')
  }

  const jsonFiles = allFiles.filter(f => !f.dir && /\.json$/i.test(f.name))
  let totalBytes = 0

  const readZipJson = async (entry: any): Promise<Record<string, any> | null> => {
    const txt = await entry.async('string')
    totalBytes += Buffer.byteLength(txt, 'utf8')
    if (txt.length > MAX_DECOMPRESSED_SIZE || totalBytes > MAX_DECOMPRESSED_SIZE) {
      throw new BadRequest('ZIP entry too large after decompression')
    }
    try {
      const parsed = JSON.parse(txt)
      return isPlainObject(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  const desiredType = kind === 'printer' ? 'machine' : kind
  const refKey =
    kind === 'printer' ? 'printer_config' : kind === 'filament' ? 'filament_config' : 'process_config'
  const folderPrefix = kind === 'printer' ? 'printer/' : kind === 'filament' ? 'filament/' : 'process/'

  // Check bundle_structure.json first when present
  const manifestEntry = resolveZipEntry(zip, 'bundle_structure.json')
  if (manifestEntry) {
    const manifest = await readZipJson(manifestEntry)
    if (manifest) {
      const rawRef = manifest[refKey]
      const refs = Array.isArray(rawRef) ? rawRef : typeof rawRef === 'string' ? [rawRef] : []
      for (const ref of refs) {
        if (typeof ref !== 'string') continue
        const targetEntry = resolveZipEntry(zip, ref)
        if (!targetEntry) continue
        const targetObj = await readZipJson(targetEntry)
        if (targetObj) return targetObj
      }
    }
  }

  let folderMatch: Record<string, any> | undefined
  let firstObj: Record<string, any> | undefined

  for (const f of jsonFiles) {
    const normName = String(f.name || '').replace(/\\/g, '/').replace(/^\.\//, '')
    if (normName.toLowerCase() === 'bundle_structure.json') continue

    const obj = await readZipJson(f)
    if (!obj) continue

    if (!firstObj) firstObj = obj

    if (String(obj.type || '').toLowerCase() === desiredType) {
      return obj
    }

    if (!folderMatch && normName.toLowerCase().startsWith(folderPrefix)) {
      folderMatch = obj
    }

    const rawRef = obj[refKey]
    const refs = Array.isArray(rawRef) ? rawRef : typeof rawRef === 'string' ? [rawRef] : []
    for (const ref of refs) {
      if (typeof ref !== 'string') continue
      const targetEntry = resolveZipEntry(zip, ref)
      if (!targetEntry) continue
      const obj2 = await readZipJson(targetEntry)
      if (obj2) return obj2
    }
  }

  if (folderMatch) return folderMatch
  if (firstObj) return firstObj
  throw new BadRequest('Could not find a JSON preset inside the provided ZIP/.orca file.')
}

function getAllowedExampleDirs(): string[] {
  const candidates = [
    path.resolve('.', 'example_files'),
    path.resolve(__dirname, '../../../../example_files')
  ]
  const out: string[] = []
  for (const c of candidates) {
    const real = safeRealpath(c)
    if (real && !out.includes(real)) out.push(real)
  }
  return out
}

// Try to resolve a filename against example_files folders so user can pass just a basename
function resolveExamplePresetPath(
  kind: 'printer' | 'filament' | 'process',
  name: string
): string | undefined {
  if (!name || typeof name !== 'string' || name.includes('\0')) return undefined
  const safeName = path.basename(name)
  if (!safeName || safeName === '.' || safeName === '..') return undefined
  const hasExt = !!path.extname(safeName)

  for (const baseDir of getAllowedExampleDirs()) {
    const subDir =
      kind === 'filament'
        ? path.join(baseDir, 'Filament presets')
        : kind === 'printer'
          ? path.join(baseDir, 'printer_profiles')
          : null
    if (!subDir) continue

    const candidates = [path.join(subDir, safeName)]
    if (!hasExt) {
      candidates.push(path.join(subDir, kind === 'filament' ? `${safeName}.json` : `${safeName}.orca_printer`))
    }

    for (const p of candidates) {
      const real = safeRealpath(p)
      if (real && isInsideDir(real, baseDir)) {
        try {
          if (fssync.statSync(real).isFile()) return real
        } catch {}
      }
    }
  }
  return undefined
}

async function readPresetFile(
  filePath: string,
  kind: 'printer' | 'filament' | 'process'
): Promise<Record<string, any>> {
  let stat: fssync.Stats
  try {
    stat = await fs.stat(filePath)
  } catch {
    throw new BadRequest('Preset file not found')
  }
  if (!stat.isFile()) {
    throw new BadRequest('Preset path is not a regular file')
  }

  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.json') {
    const content = await fs.readFile(filePath, 'utf8')
    return parseJsonObject(content, 'Invalid JSON in preset file')
  }
  if (SUPPORTED_ARCHIVE_EXTS.has(ext)) {
    const buf = await fs.readFile(filePath)
    return loadJsonFromZipBuffer(buf, kind)
  }
  throw new BadRequest(`Unsupported file extension: ${ext}`)
}

async function loadPresetFromInputs(
  kind: 'printer' | 'filament' | 'process',
  raw: any,
  params?: any
): Promise<Record<string, any>> {
  // 1) Multipart file support (koa-body)
  const anyParams: any = params ?? {}
  const filesContainer =
    anyParams?.koa?.request?.files ?? anyParams?.files ?? anyParams?.koa?.ctx?.request?.files
  let fileObj: any | undefined
  if (filesContainer) {
    fileObj = filesContainer['file'] ?? filesContainer.file
    if (Array.isArray(fileObj)) fileObj = fileObj[0]
    if (!fileObj && typeof filesContainer === 'object') {
      const first = Object.values(filesContainer)[0]
      fileObj = Array.isArray(first) ? first[0] : first
    }
  }

  if (fileObj) {
    const filePath = fileObj.filepath || fileObj.path || fileObj.tempFilePath
    if (!filePath || typeof filePath !== 'string') throw new BadRequest('Invalid uploaded file')
    try {
      return await readPresetFile(filePath, kind)
    } finally {
      try {
        await fs.unlink(filePath)
      } catch {}
    }
  }

  // 2) Raw already-parsed object
  if (raw !== undefined && raw !== null && typeof raw === 'object') {
    if (Array.isArray(raw)) throw new BadRequest('Preset must be a JSON object')
    return raw
  }

  // 3) Raw string: path, JSON, or base64 ZIP
  if (typeof raw === 'string') {
    if (raw.includes('\0')) throw new BadRequest('Invalid input')

    if (isFilePath(raw)) {
      let candidateReal = safeRealpath(path.resolve(raw))
      if (!candidateReal && !raw.includes('/') && !raw.includes('\\')) {
        candidateReal = resolveExamplePresetPath(kind, raw) || null
      }

      if (candidateReal) {
        const allowedDirs: string[] = []
        const tmpReal = safeRealpath(os.tmpdir())
        if (tmpReal) allowedDirs.push(tmpReal)
        allowedDirs.push(...getAllowedExampleDirs())

        if (allowedDirs.some(dir => isInsideDir(candidateReal!, dir))) {
          const ext = path.extname(candidateReal).toLowerCase()
          if (ext === '.json' || SUPPORTED_ARCHIVE_EXTS.has(ext)) {
            return readPresetFile(candidateReal, kind)
          }
        }
      }
    }

    // Try JSON text
    try {
      const parsed = JSON.parse(raw)
      if (!isPlainObject(parsed)) {
        throw new BadRequest('Preset must be a JSON object')
      }
      return parsed
    } catch (err) {
      if (err instanceof BadRequest) throw err
    }

    // Base64 ZIP detection
    if (isLikelyBase64Zip(raw)) {
      if (raw.length > MAX_BASE64_ZIP_CHARS) {
        throw new BadRequest('Base64 ZIP payload exceeds maximum allowed size')
      }
      const buf = Buffer.from(raw, 'base64')
      return loadJsonFromZipBuffer(buf, kind)
    }
  }

  throw new BadRequest('No valid input found. Send a multipart file, a path/JSON string, or an object.')
}

// Custom service: converts Orca exported profiles into overrides JSON
export class ProfileConverterService<ServiceParams extends ProfileConverterParams = ProfileConverterParams>
  implements ServiceInterface<ProfileConverter, ProfileConverterData, ServiceParams, ProfileConverterPatch>
{
  constructor(public options: ProfileConverterServiceOptions) {}

  async find(_params?: ServiceParams): Promise<ProfileConverter[]> {
    return []
  }

  async get(_id: Id, _params?: ServiceParams): Promise<ProfileConverter> {
    throw new BadRequest('GET is not supported on this service')
  }

  async create(data: ProfileConverterData, params?: ServiceParams): Promise<ProfileConverter>
  async create(data: ProfileConverterData[], params?: ServiceParams): Promise<ProfileConverter[]>
  async create(
    data: ProfileConverterData | ProfileConverterData[],
    _params?: ServiceParams
  ): Promise<ProfileConverter | ProfileConverter[]> {
    if (Array.isArray(data)) {
      return Promise.all(data.map(current => this.create(current, _params)))
    }

    const { type, data: raw } = (data ?? {}) as { type?: 'printer' | 'filament' | 'process'; data?: any }
    if (type !== 'printer' && type !== 'filament' && type !== 'process') {
      throw new BadRequest('Invalid or missing profile type')
    }

    // Load the right preset JSON from file/raw
    let obj = await loadPresetFromInputs(type, raw, _params)

    if (typeof obj.inherits === 'string' && obj.inherits) {
      const profileType: ProfileType = type === 'printer' ? 'machine' : type
      const parent = resolveProfileConfig(this.options.app, obj.inherits, profileType)
      if (parent && Object.keys(parent).length > 0) {
        obj = { ...parent, ...obj }
      }
    }

    // Flatten to options record expected by slicer services
    const options = flattenPreset(obj)
    return { options }
  }

  // Not exposed/used; keep minimal stubs in case Feathers calls them internally
  async update(
    _id: NullableId,
    _data: ProfileConverterData,
    _params?: ServiceParams
  ): Promise<ProfileConverter> {
    throw new BadRequest('UPDATE is not supported on this service')
  }

  async patch(
    _id: NullableId,
    _data: ProfileConverterPatch,
    _params?: ServiceParams
  ): Promise<ProfileConverter> {
    throw new BadRequest('PATCH is not supported on this service')
  }

  async remove(_id: NullableId, _params?: ServiceParams): Promise<ProfileConverter> {
    throw new BadRequest('REMOVE is not supported on this service')
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
