import { describe, expect, it } from 'vitest'

import { APP_TITLE } from '@/appMeta'

describe('application scaffold', () => {
  it('uses the approved workbench title', () => {
    expect(APP_TITLE).toBe('Model Metadata Workbench')
  })
})
