import { vi } from 'vitest'

// Keep exercising the retained native behavior; personal tests use the actual fork identity.
vi.mock('./lib/personal-build.ts', () => ({ PERSONAL_BUILD: false }))
