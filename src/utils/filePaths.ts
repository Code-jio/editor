function stripQueryAndFragment(value: string): string {
  const delimiterIndex = value.search(/[?#]/u)
  return delimiterIndex === -1 ? value : value.slice(0, delimiterIndex)
}

function decodePercentEscapes(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value.replace(/(?:%[0-9a-f]{2})+/giu, (encoded) => {
      try {
        return decodeURIComponent(encoded)
      } catch {
        return encoded
      }
    })
  }
}

function collapseSegments(value: string): string {
  const segments: string[] = []

  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      segments.pop()
      continue
    }
    segments.push(segment)
  }

  return segments.join('/')
}

export function normalizeSlashes(value: string): string {
  return value.replaceAll('\\', '/')
}

export function normalizeVirtualPath(value: string): string {
  const withoutSuffix = stripQueryAndFragment(normalizeSlashes(value))
  const decodedPath = decodePercentEscapes(withoutSuffix)
  return collapseSegments(normalizeSlashes(decodedPath))
}

export function normalizeLocalFilePath(value: string): string {
  // File names are literal paths, not URI references. Keep #, ? and % escapes.
  return collapseSegments(normalizeSlashes(value))
}

export function normalizeResourceRequest(value: string): string {
  return canonicalizeResourceRequest(value)
}

export function canonicalizeResourceRequest(value: string): string {
  const normalizedRequest = normalizeSlashes(value.trim())
  const withoutSuffix = stripQueryAndFragment(normalizedRequest)
  const decodedRequest = decodePercentEscapes(withoutSuffix)
  return normalizeSlashes(decodedRequest).trim()
}

export function getVirtualFilePath(file: File): string {
  const relativePath =
    typeof file.webkitRelativePath === 'string'
      ? file.webkitRelativePath.trim()
      : ''
  return normalizeSlashes(relativePath === '' ? file.name : relativePath)
}

export function getVirtualDirectory(filePath: string): string {
  const normalized = normalizeVirtualPath(filePath)
  const separatorIndex = normalized.lastIndexOf('/')
  return separatorIndex === -1 ? '' : normalized.slice(0, separatorIndex)
}

export function getVirtualBasename(filePath: string): string {
  const normalized = normalizeVirtualPath(filePath)
  return getCanonicalVirtualBasename(normalized)
}

export function getCanonicalVirtualBasename(
  canonicalPath: string,
): string {
  const separatorIndex = canonicalPath.lastIndexOf('/')
  return separatorIndex === -1
    ? canonicalPath
    : canonicalPath.slice(separatorIndex + 1)
}

function getCanonicalVirtualDirectory(
  canonicalPath: string,
): string {
  const separatorIndex = canonicalPath.lastIndexOf('/')
  return separatorIndex === -1
    ? ''
    : canonicalPath.slice(0, separatorIndex)
}

export function resolveCanonicalVirtualPath(
  mainFilePath: string,
  canonicalRequestPath: string,
): string {
  const normalizedRequest = normalizeSlashes(canonicalRequestPath)
  if (normalizedRequest.startsWith('/')) {
    return collapseSegments(normalizedRequest)
  }

  const mainDirectory = getCanonicalVirtualDirectory(mainFilePath)
  return collapseSegments(
    mainDirectory === ''
      ? normalizedRequest
      : `${mainDirectory}/${normalizedRequest}`,
  )
}

export function resolveVirtualPath(
  mainFilePath: string,
  requestPath: string,
): string {
  return resolveCanonicalVirtualPath(
    normalizeVirtualPath(mainFilePath),
    canonicalizeResourceRequest(requestPath),
  )
}
