import type { OptimizationJob, OptimizationParameters } from '@/types/optimization'

export interface OptimizationCapabilities {
  protocolVersion: number
  sessionToken: string
  ktx2Available: boolean
}

export class OptimizationClient {
  private token = ''

  constructor(private readonly request: typeof fetch = globalThis.fetch.bind(globalThis), private readonly base = '/api/optimization') {}

  private async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.token) headers.set('X-Optimization-Token', this.token)
    const response = await this.request(`${this.base}${path}`, { ...init, headers })
    if (!response.ok) {
      const detail = await response.text()
      let message = detail.slice(0, 350)
      try {
        const body = JSON.parse(detail) as { error?: string | { message?: string } }
        message = typeof body.error === 'string' ? body.error : body.error?.message ?? message
      } catch { /* A proxy can return a plain-text error. */ }
      throw new Error(message || `本机优化服务请求失败 (${response.status})。`)
    }
    return response
  }

  async capabilities(signal?: AbortSignal): Promise<OptimizationCapabilities> {
    try {
      const data = await (await this.send('/capabilities', { signal })).json() as OptimizationCapabilities
      if (data.protocolVersion !== 1 || !data.sessionToken) throw new Error('优化服务版本不匹配。')
      this.token = data.sessionToken
      return data
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error('无法连接本机优化服务。请在 sharpGLTF 目录运行 npm run serve:editor。', { cause: error })
    }
  }

  async upload(data: ArrayBuffer, signal: AbortSignal): Promise<{ assetId: string; sourceHash: string }> {
    return (await this.send('/assets', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: data, signal,
    })).json()
  }

  async createJob(assetId: string, sourceRevision: number, paramsRevision: number, parameters: OptimizationParameters, signal: AbortSignal): Promise<OptimizationJob> {
    return (await this.send('/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ assetId, sourceRevision, paramsRevision, parameters }),
    })).json()
  }

  async job(id: string, signal: AbortSignal): Promise<OptimizationJob> {
    return (await this.send(`/jobs/${encodeURIComponent(id)}`, { signal })).json()
  }

  async result(id: string, signal: AbortSignal): Promise<ArrayBuffer> {
    return (await this.send(`/jobs/${encodeURIComponent(id)}/result.glb`, { signal })).arrayBuffer()
  }

  async release(kind: 'assets' | 'jobs', id: string): Promise<void> {
    await this.send(`/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true, signal: AbortSignal.timeout(5000) })
  }
}

export async function sha256(data: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map((value) => value.toString(16).padStart(2, '0')).join('')
}
