import { describe, expect, it, vi } from 'vitest'

import {
  BrowserDownloadPort,
  type BrowserDownloadEnvironment,
  type DownloadAnchor,
} from '@/services/export/downloadArtifact'
import type {
  ExportArtifact,
  ModelId,
  OperationToken,
} from '@/types/editor'

function deferred(): {
  promise: Promise<void>
  resolve: () => void
} {
  let resolve!: () => void
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function artifact(): ExportArtifact {
  return {
    fileName: 'machine-edited.glb',
    data: new Uint8Array([1, 2, 3]).buffer,
    mimeType: 'model/gltf-binary',
    exportedRevisions: new Map([['model-1' as ModelId, 3]]),
    warnings: [],
  }
}

const token: OperationToken = {
  workspaceGeneration: 7,
  operationId: 'export-7',
}

function environment(options: {
  click?: () => void
  remove?: () => void
  revokeObjectURL?: (url: string) => void
  createAnchor?: () => DownloadAnchor
  afterClickTask?: () => Promise<void>
  assertTokenCurrent?: (value: OperationToken) => void
} = {}): {
  environment: BrowserDownloadEnvironment
  anchor: DownloadAnchor
  createBlob: ReturnType<typeof vi.fn>
  createObjectURL: ReturnType<typeof vi.fn>
  revokeObjectURL: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
} {
  const remove = vi.fn(options.remove)
  const anchor: DownloadAnchor = {
    href: '',
    download: '',
    click: options.click ?? vi.fn(),
    remove,
  }
  const createBlob = vi.fn(
    (data: ArrayBuffer, mimeType: string) =>
      new Blob([data], { type: mimeType }),
  )
  const createObjectURL = vi.fn(() => 'blob:export-1')
  const revokeObjectURL = vi.fn(options.revokeObjectURL)
  return {
    environment: {
      createBlob,
      createObjectURL,
      revokeObjectURL,
      createAnchor: options.createAnchor ?? (() => anchor),
      afterClickTask: options.afterClickTask ?? (() => Promise.resolve()),
      assertTokenCurrent: options.assertTokenCurrent ?? (() => undefined),
    },
    anchor,
    createBlob,
    createObjectURL,
    revokeObjectURL,
    remove,
  }
}

describe('BrowserDownloadPort', () => {
  it('retains the Blob URL until the click task completes, then revokes exactly once', async () => {
    const clickTask = deferred()
    const assertTokenCurrent = vi.fn()
    const fixture = environment({
      afterClickTask: () => clickTask.promise,
      assertTokenCurrent,
    })
    const port = new BrowserDownloadPort(fixture.environment)

    const download = port.download(artifact(), token)
    await Promise.resolve()

    expect(fixture.createBlob).toHaveBeenCalledWith(
      artifact().data,
      'model/gltf-binary',
    )
    expect(fixture.anchor.href).toBe('blob:export-1')
    expect(fixture.anchor.download).toBe('machine-edited.glb')
    expect(fixture.anchor.click).toHaveBeenCalledTimes(1)
    expect(fixture.revokeObjectURL).not.toHaveBeenCalled()
    expect(fixture.remove).not.toHaveBeenCalled()

    clickTask.resolve()
    await download

    expect(assertTokenCurrent).toHaveBeenNthCalledWith(1, token)
    expect(assertTokenCurrent).toHaveBeenNthCalledWith(2, token)
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(fixture.revokeObjectURL).toHaveBeenCalledWith('blob:export-1')
    expect(fixture.remove).toHaveBeenCalledTimes(1)
  })

  it('revokes and removes the temporary anchor when click throws', async () => {
    const clickError = new Error('click failed')
    const fixture = environment({
      click: () => {
        throw clickError
      },
    })
    const port = new BrowserDownloadPort(fixture.environment)

    await expect(port.download(artifact(), token)).rejects.toBe(clickError)
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(fixture.remove).toHaveBeenCalledTimes(1)
  })

  it('revokes pending URLs on dispose and remains idempotent when their tasks later settle', async () => {
    const clickTask = deferred()
    const fixture = environment({
      afterClickTask: () => clickTask.promise,
    })
    const port = new BrowserDownloadPort(fixture.environment)

    const download = port.download(artifact(), token)
    await Promise.resolve()
    port.dispose()
    port.dispose()

    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(fixture.remove).toHaveBeenCalledTimes(1)
    clickTask.resolve()
    await download
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(fixture.remove).toHaveBeenCalledTimes(1)
  })

  it('does not attempt URL cleanup if Blob or URL creation fails before ownership exists', async () => {
    const blobError = new Error('Blob creation failed')
    const fixture = environment()
    fixture.environment.createBlob = () => {
      throw blobError
    }
    const port = new BrowserDownloadPort(fixture.environment)

    await expect(port.download(artifact(), token)).rejects.toBe(blobError)
    expect(fixture.createObjectURL).not.toHaveBeenCalled()
    expect(fixture.revokeObjectURL).not.toHaveBeenCalled()
  })

  it('attempts both cleanup actions and preserves the click failure with cleanup diagnostics', async () => {
    const clickError = new Error('click failed')
    const removeError = new Error('anchor removal failed')
    const revokeError = new Error('URL revocation failed')
    const fixture = environment({
      click: () => {
        throw clickError
      },
      remove: () => {
        throw removeError
      },
      revokeObjectURL: () => {
        throw revokeError
      },
    })
    const port = new BrowserDownloadPort(fixture.environment)

    await expect(port.download(artifact(), token)).rejects.toEqual(
      expect.objectContaining({
        name: 'AggregateError',
        errors: [clickError, removeError, revokeError],
      }),
    )
    expect(fixture.remove).toHaveBeenCalledTimes(1)
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('retries only unfinished cleanup after a partial release failure', async () => {
    const removeError = new Error('anchor removal failed once')
    const revokeError = new Error('URL revocation failed once')
    let removeAttempts = 0
    let revokeAttempts = 0
    const fixture = environment({
      remove: () => {
        removeAttempts += 1
        if (removeAttempts === 1) {
          throw removeError
        }
      },
      revokeObjectURL: () => {
        revokeAttempts += 1
        if (revokeAttempts === 1) {
          throw revokeError
        }
      },
    })
    const port = new BrowserDownloadPort(fixture.environment)

    await expect(port.download(artifact(), token)).rejects.toEqual(
      expect.objectContaining({
        name: 'AggregateError',
        errors: [removeError, revokeError],
      }),
    )

    expect(() => port.dispose()).not.toThrow()
    port.dispose()

    expect(fixture.remove).toHaveBeenCalledTimes(2)
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('retains URL ownership when anchor creation and initial revocation fail', async () => {
    const anchorError = new Error('anchor creation failed')
    const revokeError = new Error('URL revocation failed once')
    let revokeAttempts = 0
    const fixture = environment({
      createAnchor: () => {
        throw anchorError
      },
      revokeObjectURL: () => {
        revokeAttempts += 1
        if (revokeAttempts === 1) {
          throw revokeError
        }
      },
    })
    const port = new BrowserDownloadPort(fixture.environment)

    await expect(port.download(artifact(), token)).rejects.toEqual(
      expect.objectContaining({
        name: 'AggregateError',
        errors: [anchorError, revokeError],
      }),
    )

    expect(() => port.dispose()).not.toThrow()
    port.dispose()

    expect(fixture.remove).not.toHaveBeenCalled()
    expect(fixture.revokeObjectURL).toHaveBeenCalledTimes(2)
  })
})
