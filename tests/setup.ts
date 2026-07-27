import { afterEach } from 'vitest'
import { config } from '@vue/test-utils'

afterEach(() => {
  document.body.innerHTML = ''
})

config.global.stubs = {
  transition: false,
  'transition-group': false,
}

