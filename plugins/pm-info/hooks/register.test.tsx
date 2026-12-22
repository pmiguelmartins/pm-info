import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'pm-info',
  component: 'Pane',
  requestId: 'pm-info',
  props: {
    title: 'Projeto',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

// Disco, sessão e motor simulados: o projeto é `/p`, um repositório git
function world(on: On, files: string[] = [], shared: Record<string, unknown> = {}) {
  const disk = new Map(files.map(path => [path, 1]))
  const published: unknown[] = []
  const result = {} as Record<string, unknown>
  const state = { disk, opens: 0, effect: () => {}, result, published, statuses: [] as unknown[] }
  on('session.id', () => ({ value: 'esta' }))
  // `shared` é o armazenamento comum às sessões; `published` regista o que esta lá escreve
  const store = new Map(Object.entries(shared))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.set', (_, e) => {
    published.push(e.value)
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)

    return { value: undefined }
  })
  on('session.root', () => ({ value: '/p' }))
  on('session.cwd', () => ({ value: '/p' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('env.get', () => ({ value: '/home/u' }))
  on('ui.status', (_, e) => {
    state.statuses.push(e)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'pm-info' } }))
  on('ui.open', () => {
    state.opens += 1

    return { value: { isPlaced: true } }
  })
  on('fs.exists', (_, e) => ({ value: disk.has(e.path) }))
  on('fs.list', (_, e) => ({
    value: [...disk]
      .filter(([path]) => path.slice(0, path.lastIndexOf('/')) === e.path)
      .map(([path, mtimeMs]) => ({
        name: path.slice(path.lastIndexOf('/') + 1),
        kind: 'file' as const,
        size: 1,
        mtimeMs,
        isLink: false,
      })),
  }))
  on('process.run', (_, e) => {
    // o motor recusa a um plugin qualquer comando que cite um ficheiro de definições
    if (e.argv.some(arg => arg.endsWith('settings.json'))) return { deny: 'recusado' }
    const cwd = e.init?.cwd ?? ''
    const isProject = cwd === '/p' || cwd.startsWith('/p/')
    const listed = [...disk.keys()].filter(path => path.startsWith(`${cwd}/`))

    return {
      value: {
        exitCode: isProject ? 0 : 1,
        stdout:
          isProject && e.argv[1] === 'ls-files'
            ? listed.map(path => path.slice(cwd.length + 1)).join('\0')
            : '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  // `effect` é o que a ferramenta faz ao disco
  on('tool.call', () => {
    state.effect()
    state.effect = () => {}

    return { result: state.result }
  })

  return state
}

test('a árvore marca o que é lido, alterado, criado e eliminado', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js', '/p/b.js', '/p/c.js'])

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/p/a.js' })
  // o arranque abre o painel uma única vez; uma leitura não o volta a abrir
  expect(state.opens).toBe(1)
  state.effect = () => {
    state.disk.set('/p/b.js', 2)
    state.disk.delete('/p/c.js')
    state.disk.set('/p/d.js', 1)
  }
  await $.tool.call({ tool: 'Bash', command: 'true' })
  expect(state.opens).toBe(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const file of ['a.js', 'b.js', 'c.js', 'd.js']) {
    expect(await ui.find({ key: `act:${file}` })).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(4\)/ })).toBeDefined()
  expect(await ui.find({ key: 'file:b.js' })).toBeDefined()
  expect(await ui.find({ key: 'file:c.js' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Fora do projeto/ })).toBeUndefined()
  await ui.unmount()
})

test('não marca o que é alterado por fora desta sessão', async ($, on) => {
  const clock = mock.clock(on)
  const state = world(on, ['/p/a.js', '/p/b.js', '/p/c.js'])

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  // outra sessão mexe no disco entre duas ferramentas desta
  state.disk.set('/p/b.js', 2)
  state.disk.delete('/p/c.js')
  state.disk.set('/p/d.js', 1)
  await clock.advance(10000)
  await $.tool.call({ tool: 'Read', file_path: '/p/a.js' })
  await $.tool.call({ tool: 'Bash', command: 'true' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(1\)/ })).toBeDefined()
  // só o arranque abriu o painel
  expect(state.opens).toBe(1)
  await ui.unmount()
})

test('mostra os ficheiros mexidos fora da pasta do projeto', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js', '/home/u/notas.md', '/home/u/x/velho.txt', '/etc/hosts'])

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  state.effect = () => state.disk.set('/home/u/x/novo.js', 1)
  await $.tool.call({ tool: 'Write', file_path: '/home/u/x/novo.js', content: '' })
  state.effect = () => {
    state.disk.delete('/home/u/x/velho.txt')
    state.disk.set('/home/u/notas.md', 2)
  }
  await $.tool.call({ tool: 'Bash', command: 'cd /home/u/x && rm velho.txt && date > ~/notas.md' })
  await $.tool.call({ tool: 'Read', file_path: '/etc/hosts' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Fora do projeto/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(4\)/ })).toBeDefined()
  expect(await ui.find({ key: 'file:/home/u/x/novo.js' })).toBeDefined()
  expect(await ui.find({ key: 'file:/home/u/notas.md' })).toBeDefined()
  expect(await ui.find({ key: 'file:/etc/hosts' })).toBeDefined()
  expect(await ui.find({ key: 'file:/home/u/x/velho.txt' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /~\/x/ })).toBeDefined()
  await ui.unmount()
})

test('conta os ficheiros que o motor atribui ao comando', async ($, on) => {
  mock.clock(on)
  const state = world(on)
  state.result = {
    bashEditDiff: {
      files: [{ filePath: '/outro/gerado.js', hunks: [], created: true }],
      moreFiles: 1,
      changedFiles: ['/outro/gerado.js', '/outro/mexido.js'],
    },
  }

  await $.tool.call({ tool: 'Bash', command: 'make' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(2\)/ })).toBeDefined()
  expect(await ui.find({ key: 'file:/outro/gerado.js' })).toBeDefined()
  expect(await ui.find({ key: 'file:/outro/mexido.js' })).toBeDefined()
  await ui.unmount()
})

test('o /clear não passa a atividade para a sessão seguinte', async ($, on) => {
  mock.clock(on)
  const state = world(on)
  state.effect = () => state.disk.set('/p/a.js', 1)

  await $.tool.call({ tool: 'Write', file_path: '/p/a.js', content: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(1\)/ })).toBeDefined()

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(0\)/ })).toBeDefined()
  await ui.unmount()
})

test('a atividade volta a abrir uma subpasta fechada à mão', async ($, on) => {
  mock.clock(on)
  world(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.tool.call({ tool: 'Read', file_path: '/p/src/views/a.js' })
  await ui.press({ key: 'dir:src' })
  expect(await ui.find({ key: 'file:src/views/a.js' })).toBeUndefined()

  await $.tool.call({ tool: 'Read', file_path: '/p/src/views/a.js' })
  expect(await ui.find({ key: 'file:src/views/a.js' })).toBeDefined()
  await ui.unmount()
})

test('publica as chamadas que podem mexer no disco', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js'])

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/p/a.js' })
  expect(state.published.length).toBe(0)
  await $.tool.call({ tool: 'Edit', file_path: '/p/a.js', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Bash', command: 'cat /etc/hosts' })

  expect(state.published).toEqual([
    { isShell: false, dirs: [], paths: ['/p/a.js'], start: 0 },
    { isShell: false, dirs: [], paths: ['/p/a.js'], start: 0, end: 0 },
    { isShell: true, dirs: ['/p'], paths: ['/etc/hosts'], start: 0 },
    { isShell: true, dirs: ['/p'], paths: ['/etc/hosts'], start: 0, end: 0 },
  ])
})

test('não marca o que outra sessão edita enquanto um comando corre', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js', '/p/b.js'], {
    'call:outra:0:1': { isShell: false, dirs: [], paths: ['/p/b.js'], start: 0 },
  })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  state.effect = () => {
    state.disk.set('/p/a.js', 2)
    state.disk.set('/p/b.js', 2)
  }
  await $.tool.call({ tool: 'Bash', command: 'true' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(1\)/ })).toBeDefined()
  expect(await ui.find({ key: 'pick:a.js' })).toBeDefined()
  expect(await ui.find({ key: 'pick:b.js' })).toBeUndefined()
  await ui.unmount()
})

test('com um comando de outra sessão a correr, só marca os ficheiros citados', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js', '/p/b.js'], {
    'call:outra:0:1': { isShell: true, dirs: ['/p'], paths: [], start: 0 },
  })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  state.effect = () => {
    state.disk.set('/p/a.js', 2)
    state.disk.set('/p/b.js', 2)
  }
  await $.tool.call({ tool: 'Bash', command: 'touch a.js' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Atividade na sessão \(1\)/ })).toBeDefined()
  expect(await ui.find({ key: 'pick:a.js' })).toBeDefined()
  await ui.unmount()
})

test('ignora as chamadas de outra sessão que acabaram antes do comando', async ($, on) => {
  const clock = mock.clock(on)
  const state = world(on, ['/p/a.js'], {
    'call:outra:0:1': { isShell: true, dirs: ['/p'], paths: [], start: 0, end: 5 },
  })

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await clock.advance(10000)
  state.effect = () => state.disk.set('/p/a.js', 2)
  await $.tool.call({ tool: 'Bash', command: 'true' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'pick:a.js' })).toBeDefined()
  await ui.unmount()
})

test('a atividade mostra todos os ficheiros e volta a recolher', async ($, on) => {
  mock.clock(on)
  world(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (let i = 0; i < 12; i++) {
    await $.tool.call({ tool: 'Read', file_path: `/outro/f${i}.js` })
  }
  const row = { key: 'act:/outro/f0.js' } as const
  expect(await ui.find(row)).toBeUndefined()

  await ui.press({ key: 'expand' })
  expect(await ui.find(row)).toBeDefined()

  await ui.press({ key: 'expand' })
  expect(await ui.find(row)).toBeUndefined()
  await ui.unmount()
})

test('clicar num ficheiro da atividade mostra e esconde as diferenças', async ($, on) => {
  mock.clock(on)
  world(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await $.tool.call({ tool: 'Read', file_path: '/outro/f0.js' })
  expect(await ui.find({ type: 'Text', text: /Diff:/ })).toBeUndefined()

  await ui.press({ key: 'pick:/outro/f0.js' })
  expect(await ui.find({ type: 'Text', text: /Diff: \/outro\/f0\.js/ })).toBeDefined()

  await ui.press({ key: 'pick:/outro/f0.js' })
  expect(await ui.find({ type: 'Text', text: /Diff:/ })).toBeUndefined()
  await ui.unmount()
})

test('o quadro do topo mostra os dados da status bar', async ($, on) => {
  mock.clock(on)
  world(on)
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 20000, window: 200000, percent: 10 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: '2026-12-01T10:00:00Z' }],
      cost: { usd: 2 },
    },
  }))
  on('fs.read', () => ({ value: '2026-12-01 0.5' }))

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\(90%\)/ })).toBeDefined()
  // 2 USD x 0,5
  expect(await ui.find({ type: 'Text', text: /1,00 €/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /42%/ })).toBeDefined()
  await ui.unmount()
})

test('um ficheiro de definições não impede a marcação dos commits', async ($, on) => {
  mock.clock(on)
  const state = world(on, ['/p/a.js', '/p/.claude/settings.json'])

  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  state.effect = () => state.disk.set('/p/a.js', 2)
  await $.tool.call({ tool: 'Edit', file_path: '/p/a.js', old_string: 'a', new_string: 'b' })
  await $.tool.call({
    tool: 'Edit',
    file_path: '/p/.claude/settings.json',
    old_string: 'a',
    new_string: 'b',
  })
  await $.tool.call({ tool: 'Bash', command: 'git commit -am x' })

  expect(state.statuses).toEqual([])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'pick:.claude/settings.json' })
  expect(await ui.find({ type: 'Text', text: /Já entrou num commit/ })).toBeDefined()
  await ui.unmount()
})
