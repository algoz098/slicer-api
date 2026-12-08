// For more information about this file see https://dove.feathersjs.com/guides/cli/service.class.html#custom-services
import type { Id, Params, ServiceInterface } from '@feathersjs/feathers'
import { BadRequest, NotFound } from '@feathersjs/errors'
import * as fs from 'node:fs'
import * as path from 'node:path'

import type { Application } from '../../declarations'
import type { Profiles, ProfilesData, ProfilesQuery } from './profiles.schema'

export type { Profiles, ProfilesData, ProfilesQuery }

export interface ProfilesServiceOptions {
  app: Application
}

export interface ProfilesParams extends Params<ProfilesQuery> {}

export type ProfileType = 'machine' | 'filament' | 'process'

interface ProfileInfo {
  name: string
  type: ProfileType
  vendor: string
  filePath: string
  inherits?: string
  instantiable: boolean
}

interface ProfileIndexCache {
  profiles: ProfileInfo[]
  byVendorTypeName: Map<string, ProfileInfo>
  byTypeName: Map<string, ProfileInfo[]>
  rootReal: string
}

// Cache for profile index
let profileCache: ProfileIndexCache | null = null
let profilesRoot: string | null = null

export function clearProfileCache(): void {
  profileCache = null
  profilesRoot = null
}

function isInsideDir(targetReal: string, baseReal: string): boolean {
  const prefix = baseReal.endsWith(path.sep) ? baseReal : baseReal + path.sep
  return targetReal.startsWith(prefix)
}

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target)
  } catch {
    return null
  }
}

// Parse a profile JSON file
function parseProfile(filePath: string): Record<string, unknown> | null {
  try {
    const content = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(content)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function findProfileEntry(
  profileName: string,
  type: ProfileType,
  vendor: string,
  cache: ProfileIndexCache
): { filePath: string; vendor: string } | null {
  const sameVendor = cache.byVendorTypeName.get(`${vendor}\0${type}\0${profileName}`)
  if (sameVendor) {
    return { filePath: sameVendor.filePath, vendor: sameVendor.vendor }
  }

  if (
    cache.rootReal &&
    profileName &&
    !profileName.includes('\0') &&
    !profileName.includes('/') &&
    !profileName.includes('\\') &&
    profileName !== '.' &&
    profileName !== '..'
  ) {
    const candidate = path.join(cache.rootReal, vendor, type, `${profileName}.json`)
    const candidateReal = safeRealpath(candidate)
    const vendorTypeReal = safeRealpath(path.join(cache.rootReal, vendor, type))
    if (candidateReal && vendorTypeReal && isInsideDir(candidateReal, vendorTypeReal)) {
      return { filePath: candidateReal, vendor }
    }
  }

  const crossVendor = cache.byTypeName.get(`${type}\0${profileName}`)
  if (crossVendor && crossVendor.length > 0) {
    return { filePath: crossVendor[0].filePath, vendor: crossVendor[0].vendor }
  }

  return null
}

// Resolve inheritance chain and merge configs
function resolveInheritance(
  profileName: string,
  type: ProfileType,
  vendor: string,
  cache: ProfileIndexCache,
  visited: Set<string> = new Set(),
  initialFilePath?: string
): Record<string, unknown> {
  let filePath = initialFilePath
  let currentVendor = vendor

  if (!filePath) {
    const entry = findProfileEntry(profileName, type, vendor, cache)
    if (!entry) return {}
    filePath = entry.filePath
    currentVendor = entry.vendor
  }

  const canonical = safeRealpath(filePath)
  if (!canonical || !cache.rootReal || !isInsideDir(canonical, cache.rootReal)) {
    return {}
  }

  if (visited.has(canonical)) {
    return {} // Circular reference protection
  }
  visited.add(canonical)

  const profile = parseProfile(canonical)
  if (!profile) {
    return {}
  }

  const inherits = typeof profile.inherits === 'string' && profile.inherits ? profile.inherits : undefined
  let merged: Record<string, unknown> = {}

  if (inherits) {
    merged = resolveInheritance(inherits, type, currentVendor, cache, visited)
  }

  if (Array.isArray(profile.include)) {
    for (const inc of profile.include) {
      if (typeof inc === 'string' && inc) {
        const incConfig = resolveInheritance(inc, type, currentVendor, cache, visited)
        Object.assign(merged, incConfig)
      }
    }
  }

  for (const [key, value] of Object.entries(profile)) {
    if (key !== 'inherits' && key !== 'include') {
      merged[key] = value
    }
  }

  return merged
}

function collectJsonFiles(dir: string, rootReal: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    const real = safeRealpath(fullPath)
    if (!real || !isInsideDir(real, rootReal)) {
      continue
    }

    let stat: fs.Stats
    try {
      stat = fs.statSync(real)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      collectJsonFiles(real, rootReal, out)
    } else if (stat.isFile() && entry.name.endsWith('.json')) {
      out.push(real)
    }
  }
}

// Build the profile index by scanning all vendors
function buildProfileIndex(resourcesPath: string): ProfileIndexCache {
  const profiles: ProfileInfo[] = []
  const byVendorTypeName = new Map<string, ProfileInfo>()
  const byTypeName = new Map<string, ProfileInfo[]>()
  const profilesDir = path.join(resourcesPath, 'profiles')
  const rootReal = safeRealpath(profilesDir)

  if (!rootReal) {
    return { profiles, byVendorTypeName, byTypeName, rootReal: '' }
  }

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(rootReal, { withFileTypes: true })
  } catch {
    return { profiles, byVendorTypeName, byTypeName, rootReal }
  }

  const typeDirs: { dir: string; type: ProfileType }[] = [
    { dir: 'machine', type: 'machine' },
    { dir: 'filament', type: 'filament' },
    { dir: 'process', type: 'process' }
  ]

  for (const entry of entries) {
    const vendorPath = path.join(rootReal, entry.name)
    const vendorReal = safeRealpath(vendorPath)
    if (!vendorReal || !isInsideDir(vendorReal, rootReal)) {
      continue
    }

    let stat: fs.Stats
    try {
      stat = fs.statSync(vendorReal)
    } catch {
      continue
    }

    if (!stat.isDirectory()) {
      continue
    }

    const vendor = entry.name

    for (const { dir, type } of typeDirs) {
      const typeDir = path.join(vendorReal, dir)
      const typeDirReal = safeRealpath(typeDir)
      if (!typeDirReal || !isInsideDir(typeDirReal, vendorReal)) {
        continue
      }

      const files: string[] = []
      collectJsonFiles(typeDirReal, typeDirReal, files)

      for (const filePath of files) {
        const parsed = parseProfile(filePath)
        if (!parsed) {
          continue
        }

        const name = (typeof parsed.name === 'string' && parsed.name) || path.basename(filePath, '.json')
        const inherits = typeof parsed.inherits === 'string' && parsed.inherits ? parsed.inherits : undefined
        const instantiable =
          parsed.instantiation !== 'false' && parsed.instantiation !== false && !name.startsWith('fdm_')

        const info: ProfileInfo = {
          name,
          type,
          vendor,
          filePath,
          inherits,
          instantiable
        }

        const vtKey = `${vendor}\0${type}\0${name}`
        if (!byVendorTypeName.has(vtKey)) {
          byVendorTypeName.set(vtKey, info)
        }
        const tKey = `${type}\0${name}`
        const arr = byTypeName.get(tKey)
        if (arr) {
          arr.push(info)
        } else {
          byTypeName.set(tKey, [info])
        }

        if (instantiable) {
          profiles.push(info)
        }
      }
    }
  }

  profiles.sort((a, b) =>
    a.vendor.localeCompare(b.vendor) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name)
  )

  return { profiles, byVendorTypeName, byTypeName, rootReal }
}

// Get resource path from app
function getResourcesPath(app: Application): string {
  return (app.get('orca_resourcesPath') as string) || ''
}

// Ensure index is built
function ensureIndex(app: Application): ProfileIndexCache {
  const resourcesPath = getResourcesPath(app)
  if (!profileCache || profilesRoot !== resourcesPath) {
    profilesRoot = resourcesPath
    profileCache = buildProfileIndex(resourcesPath)
  }
  return profileCache
}

export function resolveProfileConfig(
  app: Application,
  profileName: string,
  type: ProfileType,
  vendor?: string
): Record<string, unknown> | null {
  if (!profileName || typeof profileName !== 'string') return null
  const cache = ensureIndex(app)
  if (!cache.rootReal) return null

  let candidates: ProfileInfo[] = []
  if (vendor) {
    const exact = cache.byVendorTypeName.get(`${vendor}\0${type}\0${profileName}`)
    if (exact) candidates = [exact]
  }
  if (candidates.length === 0) {
    candidates = cache.byTypeName.get(`${type}\0${profileName}`) || []
  }
  if (candidates.length === 0) return null

  const match = candidates[0]
  return resolveInheritance(match.name, match.type, match.vendor, cache, new Set(), match.filePath)
}

function decodeProfileId(id: Id): string {
  const raw = String(id)
  if (raw.includes('\0')) {
    throw new BadRequest('Invalid profile identifier')
  }
  if (!raw.includes('%')) return raw
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function matchesQueryField(value: string, filter: unknown): boolean {
  if (filter === undefined) return true
  if (typeof filter === 'string') return value === filter
  if (filter && typeof filter === 'object' && !Array.isArray(filter)) {
    const ops = filter as Record<string, unknown>
    if (ops.$ne !== undefined && value === ops.$ne) return false
    if (Array.isArray(ops.$in) && !ops.$in.includes(value)) return false
    if (Array.isArray(ops.$nin) && ops.$nin.includes(value)) return false
    return true
  }
  return false
}

export class ProfilesService<ServiceParams extends ProfilesParams = ProfilesParams>
  implements ServiceInterface<Profiles, ProfilesData, ServiceParams>
{
  constructor(public options: ProfilesServiceOptions) {}

  // List all available profiles
  async find(params?: ServiceParams): Promise<Profiles[]> {
    const cache = ensureIndex(this.options.app)
    const query = params?.query || {}

    let filtered = cache.profiles
    if (query.type !== undefined) {
      filtered = filtered.filter(p => matchesQueryField(p.type, query.type))
    }
    if (query.vendor !== undefined) {
      filtered = filtered.filter(p => matchesQueryField(p.vendor, query.vendor))
    }

    return filtered.map(p => ({
      name: p.name,
      type: p.type,
      vendor: p.vendor,
      inherits: p.inherits,
      config: {} // Empty for list, use get for full config
    }))
  }

  // Get a specific profile with fully resolved config
  async get(id: Id, params?: ServiceParams): Promise<Profiles> {
    const cache = ensureIndex(this.options.app)
    const profileName = decodeProfileId(id)
    const query = params?.query || {}

    // Find matching profile
    let matches = cache.profiles.filter(p => p.name === profileName)
    if (query.type !== undefined) {
      matches = matches.filter(p => matchesQueryField(p.type, query.type))
    }
    if (query.vendor !== undefined) {
      matches = matches.filter(p => matchesQueryField(p.vendor, query.vendor))
    }

    if (matches.length === 0) {
      throw new NotFound(`Profile not found: ${profileName}`)
    }

    // Use first match if multiple
    const profile = matches[0]

    // Resolve full config with inheritance
    const config = resolveInheritance(
      profile.name,
      profile.type,
      profile.vendor,
      cache,
      new Set(),
      profile.filePath
    )

    return {
      name: profile.name,
      type: profile.type,
      vendor: profile.vendor,
      inherits: profile.inherits,
      config
    }
  }
}

export const getOptions = (app: Application) => {
  return { app }
}
