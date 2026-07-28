import {
  inject,
  markRaw,
  provide,
  type InjectionKey,
} from 'vue'

import type { EditorSession } from '@/editor/createEditorSession'

export const editorSessionKey: InjectionKey<EditorSession> =
  Symbol('EditorSession')

export function provideEditorSession(session: EditorSession): void {
  provide(editorSessionKey, markRaw(session))
}

export function useEditorSession(): EditorSession {
  const session = inject(editorSessionKey)
  if (session === undefined) {
    throw new Error('EditorSession has not been provided.')
  }
  return session
}
