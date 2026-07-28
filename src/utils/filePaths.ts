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

export function normalizeResourceRequest(value: string): string {
  const decodedRequest = decodePercentEscapes(normalizeSlashes(value.trim()))
  return normalizeSlashes(decodedRequest)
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
  const separatorIndex = normalized.lastIndexOf('/')
  return separatorIndex === -1
    ? normalized
    : normalized.slice(separatorIndex + 1)
}

export function resolveVirtualPath(
  mainFilePath: string,
  requestPath: string,
): string {
  const normalizedRequest = normalizeSlashes(requestPath)
  if (normalizedRequest.startsWith('/')) {
    return normalizeVirtualPath(normalizedRequest)
  }

  const mainDirectory = getVirtualDirectory(mainFilePath)
  return normalizeVirtualPath(
    mainDirectory === ''
      ? normalizedRequest
      : `${mainDirectory}/${normalizedRequest}`,
  )
}
