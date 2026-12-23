import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { InstallSizeService } from './diskUsage'

let directory = ''

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
  directory = ''
})

describe('InstallSizeService', () => {
  it('force le recalcul quand la vue stockage est actualisée', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'relay-storage-'))
    const service = new InstallSizeService()
    await writeFile(path.join(directory, 'first.bin'), Buffer.alloc(8))

    expect(await service.size(directory)).toBe(8)
    await writeFile(path.join(directory, 'second.bin'), Buffer.alloc(12))
    expect(await service.size(directory)).toBe(8)
    expect(await service.size(directory, true)).toBe(20)
  })
})
