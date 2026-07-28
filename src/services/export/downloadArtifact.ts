import type {
  ExportArtifact,
  OperationToken,
} from '@/types/editor'
import type { DownloadPort } from '@/types/ports'
import { runCleanupActions } from '@/editor/cleanup'

export interface DownloadAnchor {
  href: string
  download: string
  click(): void
  remove(): void
}

export interface BrowserDownloadEnvironment {
  createBlob(data: ArrayBuffer, mimeType: string): Blob
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
  createAnchor(): DownloadAnchor
  afterClickTask(): Promise<void>
  assertTokenCurrent(token: OperationToken): void
}

function defaultEnvironment(): BrowserDownloadEnvironment {
  return {
    createBlob: (data, mimeType) => new Blob([data], { type: mimeType }),
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    createAnchor: () => {
      const anchor = document.createElement('a')
      anchor.hidden = true
      document.body.append(anchor)
      return anchor
    },
    afterClickTask: () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0)
      }),
    assertTokenCurrent: () => undefined,
  }
}

interface ActiveDownload {
  anchor?: DownloadAnchor
  readonly url: string
  anchorRemoved: boolean
  urlRevoked: boolean
}

export class BrowserDownloadPort implements DownloadPort {
  private readonly environment: BrowserDownloadEnvironment
  private readonly active = new Set<ActiveDownload>()
  private disposed = false

  constructor(environment: BrowserDownloadEnvironment = defaultEnvironment()) {
    this.environment = environment
  }

  async download(
    artifact: ExportArtifact,
    token: OperationToken,
  ): Promise<void> {
    if (this.disposed) {
      throw new Error('The download port has been disposed.')
    }

    this.environment.assertTokenCurrent(token)
    const blob = this.environment.createBlob(
      artifact.data,
      artifact.mimeType,
    )
    const url = this.environment.createObjectURL(blob)
    const download: ActiveDownload = {
      url,
      anchorRemoved: true,
      urlRevoked: false,
    }
    this.active.add(download)

    let anchor: DownloadAnchor
    try {
      anchor = this.environment.createAnchor()
      download.anchor = anchor
      download.anchorRemoved = false
    } catch (error: unknown) {
      runCleanupActions(
        [
          () => {
            throw error
          },
          () => this.release(download),
        ],
        'Download setup and cleanup both failed.',
      )
      throw error
    }

    try {
      anchor.href = url
      anchor.download = artifact.fileName
      anchor.click()
      await this.environment.afterClickTask()
      this.environment.assertTokenCurrent(token)
    } catch (error: unknown) {
      runCleanupActions(
        [
          () => {
            throw error
          },
          () => this.release(download),
        ],
        'Download and cleanup both failed.',
      )
      throw error
    }
    this.release(download)
  }

  dispose(): void {
    this.disposed = true

    runCleanupActions(
      [...this.active].map(
        (download) => () => this.release(download),
      ),
      'Multiple pending downloads failed to clean up.',
    )
  }

  private release(download: ActiveDownload): void {
    if (download.anchorRemoved && download.urlRevoked) {
      this.active.delete(download)
      return
    }

    const cleanupActions: Array<() => void> = []
    if (!download.anchorRemoved && download.anchor !== undefined) {
      cleanupActions.push(() => {
        download.anchor?.remove()
        download.anchorRemoved = true
      })
    }
    if (!download.urlRevoked) {
      cleanupActions.push(() => {
        this.environment.revokeObjectURL(download.url)
        download.urlRevoked = true
      })
    }

    try {
      runCleanupActions(
        cleanupActions,
        'Download artifact cleanup failed.',
      )
    } finally {
      if (download.anchorRemoved && download.urlRevoked) {
        this.active.delete(download)
      }
    }
  }
}
