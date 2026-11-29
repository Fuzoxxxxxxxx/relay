import { describe, expect, it } from 'vitest'
import { parseProcessList } from './processSnapshot'

describe('parseProcessList', () => {
  it('lit un tableau JSON de Win32_Process et normalise les champs vides', () => {
    const json = JSON.stringify([
      { ProcessId: 10, ParentProcessId: 4, Name: 'Foo.exe', ExecutablePath: 'C:\\Jeux d’été\\Foo.exe', Created: 1_700_000_000_000 },
      { ProcessId: 11, ParentProcessId: 10, Name: 'System', ExecutablePath: null, Created: null },
    ])
    expect(parseProcessList(json)).toEqual([
      { pid: 10, ppid: 4, name: 'Foo.exe', path: 'C:\\Jeux d’été\\Foo.exe', createdAt: 1_700_000_000_000 },
      { pid: 11, ppid: 10, name: 'System', path: null, createdAt: null },
    ])
  })

  it('accepte un objet unique et ignore les entrées invalides', () => {
    expect(parseProcessList('{"ProcessId":5,"ParentProcessId":1,"Name":"a.exe"}')).toHaveLength(1)
    expect(parseProcessList('[{"ProcessId":"x","Name":"a.exe"},null,42,{"ProcessId":7}]')).toEqual([])
    expect(parseProcessList('   ')).toEqual([])
  })

  it('rejette un JSON illisible', () => {
    expect(() => parseProcessList('pas du json')).toThrow('illisible')
  })
})
