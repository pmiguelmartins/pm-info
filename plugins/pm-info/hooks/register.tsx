import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Kind, Usage } from '../types'
import { VERSION } from './version'

const PANE = 'pm-info'
const TITLE = 'PM Info'
const TOP_ROWS = 10
// limite de caminhos citados num comando que se vão procurar no disco
const CITED_MAX = 500
// limite de caminhos que um comando publica para as outras sessões
const CITED_SHARED_MAX = 50
// tempo que uma chamada publicada se mantém no armazenamento comum
const KEEP_MS = 60 * 60 * 1000

const filesAtom = atom({ plugin: 'pm-info', key: 'files' } as const, [])
const marksAtom = atom({ plugin: 'pm-info', key: 'marks' } as const, {})
const openAtom = atom({ plugin: 'pm-info', key: 'open' } as const, {})
const lastAtom = atom({ plugin: 'pm-info', key: 'last' } as const, '')
const openedAtom = atom({ plugin: 'pm-info', key: 'opened' } as const, false)
const readingAtom = atom({ plugin: 'pm-info', key: 'reading' } as const, [])
// número de agentes (subagentes) a trabalhar neste momento
const agentsAtom = atom({ plugin: 'pm-info', key: 'agents' } as const, 0)
const baseAtom = atom({ plugin: 'pm-info', key: 'base' } as const, '')
const expandedAtom = atom({ plugin: 'pm-info', key: 'expanded' } as const, false)
// ficheiro da Atividade cujas diferenças estão a ser mostradas
const diffAtom = atom({ plugin: 'pm-info', key: 'diff' } as const, '')
// limite de linhas de diff mostradas no painel
const DIFF_MAX = 120
// dados da status bar (modelo, contexto, custo e limites do plano) mostrados no quadro do topo
const NO_USAGE: Usage = { model: '', tokens: 0, percent: 0, window: 0, usd: null, limits: [] }
// linhas do resto do painel escondidas acima, quando o quadro do topo está fixo
const scrollAtom = atom({ plugin: 'pm-info', key: 'scroll' } as const, 0)
const usageAtom = atom({ plugin: 'pm-info', key: 'usage' } as const, NO_USAGE)
// taxa USD->EUR usada quando o cache da status line não existe
const USD_EUR = 0.91174

// Paleta Catppuccin Mocha, usada em todo o painel
const MOCHA = {
  rosewater: '#f5e0dc',
  pink: '#f5c2e7',
  mauve: '#cba6f7',
  red: '#f38ba8',
  peach: '#fab387',
  orange: '#ff9e3b',
  white: '#ffffff',
  yellow: '#f9e2af',
  green: '#a6e3a1',
  teal: '#94e2d5',
  sky: '#89dceb',
  sapphire: '#74c7ec',
  blue: '#89b4fa',
  lavender: '#b4befe',
  overlay: '#7f849c',
  surface: '#585b70',
} as const

// cor viva do nome, fundo escuro da linha e texto da etiqueta de cada estado
const LOOK = {
  read: { color: '#a78bfa', tint: '#2b2750' },
  changed: { color: '#f0a050', tint: '#3d2b1a' },
  created: { color: '#5fd68a', tint: '#1d3b2a' },
  committed: { color: '#5fd68a', tint: '#1d3b2a' },
  deleted: { color: '#f07178', tint: '#3d1f26' },
} as const

// Ícones Nerd Font por tipo de ficheiro, com a cor habitual de cada tecnologia
// na app desktop não há Nerd Font: nesse caso usam-se símbolos Unicode/emoji comuns
let PLAIN = false
const FOLDER = {
  get open() {
    return PLAIN ? '📂' : '\uf07c'
  },
  get closed() {
    return PLAIN ? '📁' : '\uf07b'
  },
}
const OTHER = {
  get icon() {
    return PLAIN ? '📄' : '\uf15b'
  },
  color: MOCHA.overlay,
}
const TYPES: [RegExp, string, string][] = [
  [/\.vue$/, '', MOCHA.teal],
  [/\.[cm]?js$/, '', MOCHA.yellow],
  [/\.ts$/, '', MOCHA.blue],
  [/\.json$/, '', MOCHA.yellow],
  [/\.mdx?$/, '', MOCHA.sky],
  [/\.(css|s[ac]ss)$/, '', MOCHA.blue],
  [/\.html?$/, '', MOCHA.rosewater],
  [/\.php$/, '', MOCHA.sapphire],
  [/\.(png|jpe?g|gif|svg|webp|ico)$/, '', MOCHA.teal],
  [/\.pdf$/, '', MOCHA.rosewater],
  [/(^\.git|\.patch$)/, '', MOCHA.sky],
  [/(lock\.(yaml|json)|\.lock)$/, '', MOCHA.overlay],
  [/(^\.env|\.ya?ml$|\.toml$|\.config\.[cm]?js$|rc$)/, '', MOCHA.overlay],
]

// os nomes mais específicos (lock, config) ganham à extensão
function typeOf(name: string) {
  const found = [...TYPES].reverse().find(([pattern]) => pattern.test(name))

  return found ? { icon: PLAIN ? '📄' : found[1], color: found[2] } : OTHER
}

// A cor de uma pasta é a do estado mais importante que tem lá dentro
const RANK: Record<Kind, number> = { read: 1, committed: 2, changed: 3, created: 4, deleted: 5 }

// Uma leitura nunca apaga a marca de uma alteração
function merge(old: Kind | undefined, kind: Kind): Kind {
  if (kind === 'read') return old ?? 'read'
  if (kind === 'committed') return 'committed'
  if (kind === 'changed') return old === 'created' ? 'created' : 'changed'
  if (kind === 'created') return old === 'deleted' || old === 'committed' ? 'changed' : 'created'

  return 'deleted'
}

async function mark($: EngineInterface, found: [string, Kind][]) {
  if (found.length === 0) return
  await update($, marksAtom, marks => {
    const result = { ...marks }
    for (const [path, kind] of found) {
      const merged = merge(result[path], kind)
      // uma alteração passa para o fim: a ordem das chaves é a ordem de atividade
      if (kind !== 'read') delete result[path]
      result[path] = merged
    }

    return result
  })
  await update($, lastAtom, () => found[found.length - 1]![0])
  // um eliminado só aparece no resumo: não há linha na árvore para mostrar
  await reveal(
    $,
    found.filter(([, kind]) => kind !== 'deleted').map(([path]) => path),
  )
  if (found.some(([, kind]) => kind !== 'read')) await openOnce($)
}

// Os ficheiros alterados ou novos que o git já tem limpos (sem diferenças) entraram num commit
async function markCommitted($: EngineInterface, root: string) {
  const marks = await read($, marksAtom)
  const folders = new Map<string, [string, string][]>()
  for (const [key, kind] of Object.entries(marks)) {
    if (kind !== 'changed' && kind !== 'created') continue
    const full = fullOf(key, root)
    const slash = full.lastIndexOf('/')
    const cwd = full.slice(0, slash) || '/'
    folders.set(cwd, [...(folders.get(cwd) ?? []), [key, full.slice(slash + 1)]])
  }
  // os nomes dos ficheiros nunca vão nos argumentos: o motor recusa a um plugin um comando
  // que cite um ficheiro de definições do Claude Code (p. ex. `.claude/settings.json`)
  const found: [string, Kind][] = []
  for (const [cwd, entries] of folders) {
    // uma pasta recusada ou fora de um repositório não impede as restantes
    const list = (args: string[]) =>
      git($, cwd, args).then(out => new Set(out.split('\0').filter(Boolean)))
    try {
      const tracked = await list(['ls-files', '-z', '--', '.'])
      const changed = await list(['diff', '--name-only', '-z', '--relative', '--', '.'])
      const staged = await list(['diff', '--cached', '--name-only', '-z', '--relative', '--', '.'])
      for (const [key, name] of entries) {
        if (tracked.has(name) && !changed.has(name) && !staged.has(name))
          found.push([key, 'committed'])
      }
    } catch {
      continue
    }
  }
  await mark($, found)
}

// Abre o painel ao iniciar a sessão (ou na primeira alteração, se ainda não abriu); depois de
// fechado, não volta a abrir sozinho
async function openOnce($: EngineInterface) {
  if (await read($, openedAtom)) return
  await update($, openedAtom, () => true)
  await $.ui.open({ id: PANE, title: TITLE, backgroundColor: "transparent" })
}

// Abre as subpastas dos ficheiros com atividade, mesmo as fechadas à mão
async function reveal($: EngineInterface, paths: string[]) {
  const dirs = new Set(
    paths.flatMap(path => {
      const parts = path.split('/').slice(0, -1)

      return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
    }),
  )
  await update($, openAtom, open =>
    Object.fromEntries(Object.entries(open).filter(([dir]) => !dirs.has(dir))),
  )
}

function normalize(path: string) {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  return `/${parts.join('/')}`
}

// Caminho absoluto de um caminho relativo a `base` ou à pasta pessoal (`~`)
function absolute(path: string, base: string, home: string) {
  if (path === '~' || path.startsWith('~/')) return normalize(`${home}${path.slice(1)}`)

  return normalize(path.startsWith('/') ? path : `${base}/${path}`)
}

// Chave de um ficheiro: relativa à raiz do projeto ou, se ficar fora dele, absoluta
function keyOf(path: string, root: string) {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
}

const fullOf = (key: string, root: string) => (key.startsWith('/') ? key : `${root}/${key}`)

// Para mostrar: a pasta pessoal abreviada em `~`
function short(path: string, home: string) {
  const isHome = home !== '' && (path === home || path.startsWith(`${home}/`))

  return isHome ? `~${path.slice(home.length)}` : path
}

// Caminhos citados num comando e pastas para onde ele aponta (aproximação, palavra a palavra)
function parseCommand(command: string, cwd: string, home: string) {
  const words: string[] = command.match(/[^\s'"`;|&()<>=]+/g) ?? []
  const cited = new Set<string>()
  const dirs = new Set([cwd])
  let base = cwd
  words.forEach((word, index) => {
    if (word.startsWith('-') || cited.size >= CITED_MAX) return
    const path = absolute(word, base, home)
    const option = words[index - 1]
    // as palavras a seguir a um `cd` são relativas à nova pasta
    if (option === 'cd') base = path
    if (option === 'cd' || option === '-C') dirs.add(path)
    if (!path.startsWith('/dev/')) cited.add(path)
  })

  return { cited: [...cited], dirs: [...dirs] }
}

// Uma chamada que pode mexer no disco, publicada no armazenamento comum a todas as sessões
type Call = {
  isShell: boolean
  start: number
  end?: number
  // as pastas em que um comando pode mexer (vazio num Edit ou Write)
  dirs: string[]
  // o ficheiro de um Edit ou Write, ou os citados por um comando fora dessas pastas
  paths: string[]
}

type Published = { key: string; call: Call }

const isUnder = (path: string, dirs: string[]) => dirs.some(dir => path.startsWith(`${dir}/`))

// O que um comando publica: a pasta pessoal e a raiz do disco abrangeriam quase tudo
function shellScope(root: string, home: string, parsed: ReturnType<typeof parseCommand>) {
  const dirs = [...new Set([root, ...parsed.dirs])].filter(dir => dir !== home && dir !== '/')
  const paths = parsed.cited.filter(path => !isUnder(path, dirs)).slice(0, CITED_SHARED_MAX)

  return { isShell: true, dirs, paths }
}

let serial = 0

// O armazém é partilhado entre sessões e usa um ficheiro de bloqueio: se estiver ocupado,
// espera um pouco e volta a tentar antes de desistir
async function locked<T>($: EngineInterface, run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= 5 || !String(error).includes('Lock file')) throw error
      await $.clock.sleep(100 * (attempt + 1))
    }
  }
}

async function announce($: EngineInterface, scope: Pick<Call, 'isShell' | 'dirs' | 'paths'>) {
  try {
    const session = await $.session.id()
    const call: Call = { ...scope, start: await $.clock.now() }
    serial += 1
    const key = `call:${session}:${call.start}:${serial}`
    await locked($, () => $.store.set(key, call))

    return { key, call }
  } catch (error) {
    await report($, error)

    return undefined
  }
}

// Fecha uma chamada publicada; a que não chegou a mexer em nada é retirada
async function settle($: EngineInterface, { key, call }: Published, isVoid: boolean) {
  try {
    const end = await $.clock.now()
    if (isVoid) await locked($, () => $.store.delete(key))
    else await locked($, () => $.store.set(key, { ...call, end }))
  } catch (error) {
    await report($, error)
  }
}

// As chamadas de outras sessões que se cruzaram com o intervalo iniciado em `start`. Apaga as
// antigas, incluindo as de uma sessão que fechou a meio de um comando
async function foreignCalls($: EngineInterface, start: number) {
  const own = `call:${await $.session.id()}:`
  const now = await $.clock.now()
  const found: Call[] = []
  for (const key of await $.store.keys()) {
    if (!key.startsWith('call:')) continue
    const call = (await $.store.get(key)) as Call | undefined
    if (!call) continue
    if (now - (call.end ?? call.start) > KEEP_MS) await $.store.delete(key)
    else if (!key.startsWith(own) && (call.end ?? now) >= start) found.push(call)
  }

  return found
}

// O disco é comum a todas as sessões: diz se uma alteração vista durante um comando pode ser de
// outra. O ficheiro de um Edit ou Write alheio é sempre dela; o de um comando alheio só fica se o
// comando desta sessão o citar
function isForeign(path: string, cited: Set<string>, others: Call[]) {
  if (others.some(call => !call.isShell && call.paths.includes(path))) return true
  if (cited.has(path)) return false

  return others.some(
    call => call.isShell && (call.paths.includes(path) || isUnder(path, call.dirs)),
  )
}

// A pasta onde o Claude foi aberto: fica fixa, mesmo que a sessão mude de pasta
async function baseOf($: EngineInterface) {
  const saved = await read($, baseAtom)
  if (saved) return saved
  // no arranque de um chat novo a raiz pode ainda não estar pronta: usa a pasta atual e não a guarda
  const root = (await $.session.root()) || (await $.session.cwd())
  if (root) await update($, baseAtom, () => root)

  return root
}

async function git($: EngineInterface, cwd: string, args: string[]) {
  const ran = await $.process.run(['git', ...args], { cwd })
  if (ran.exitCode !== 0) throw new Error(ran.stderr)

  return ran.stdout
}

// Linhas do diff de um ficheiro contra o último commit (ou contra vazio, se for novo)
async function diffOf($: EngineInterface, full: string, kind: Kind): Promise<string[]> {
  if (kind === 'read') return ['Só foi lido: sem alterações.']
  if (kind === 'committed') return ['Já entrou num commit.']
  const cwd = full.slice(0, full.lastIndexOf('/')) || '/'
  const target = await $.process.run(['git', 'diff', 'HEAD', '--', full], { cwd })
  let out = target.exitCode === 0 ? target.stdout : ''
  if (out.trim() === '' && kind === 'created') {
    out = (await $.process.run(['git', 'diff', '--no-index', '--', '/dev/null', full], { cwd }))
      .stdout
  }
  if (out.trim() === '') {
    return [kind === 'deleted' ? 'Eliminado (sem diff disponível).' : 'Sem diferenças em git.']
  }
  const lines = out
    .split('\n')
    .filter(line => !/^(diff --git|index |new file mode|deleted file mode)/.test(line))
    // sem linhas em branco (contexto ou acrescentadas/removidas)
    .filter(line => line.replace(/^[ +-]/, '').trim() !== '')
  const more = lines.length - DIFF_MAX

  return more > 0 ? [...lines.slice(0, DIFF_MAX), `… (mais ${more} linhas)`] : lines
}

// Ficheiros do projeto e dos submodules, sem os ignorados pelo git
async function listFiles($: EngineInterface, root: string) {
  // fora de um repositório git só entram os ficheiros acedidos na sessão
  const repo = await $.process.run(['git', 'rev-parse', '--is-inside-work-tree'], { cwd: root })
  if (repo.exitCode !== 0) return []
  // `submodule status` não corre shell (o `foreach` corre, e o motor pode recusá-lo)
  const out = await git($, root, ['submodule', 'status', '--recursive'])
  // linha: `<marca><sha> <caminho> (<descrição>)`; a partir de uma subpasta, o git também
  // devolve submodules fora dela (`../`)
  const modules = out
    .split('\n')
    .map(line => /^.\S+ (.+?)(?: \(.*\))?$/.exec(line)?.[1] ?? '')
    .filter(module => module && !module.startsWith('../'))
  const lists = await Promise.all(
    ['', ...modules].map(async module => {
      const listed = await git($, module ? `${root}/${module}` : root, [
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
      ])

      return listed
        .split('\0')
        .filter(Boolean)
        .map(path => (module ? `${module}/${path}` : path))
    }),
  )

  return lists.flat().filter(path => !modules.includes(path))
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

// Assinatura (tipo, data e tamanho) de cada caminho absoluto que existe no disco
async function takeSnapshot($: EngineInterface, paths: string[]) {
  const wanted = new Set(paths)
  const dirs = [...new Set(paths.map(path => parentOf(path) || '/'))]
  const snapshot = new Map<string, string>()
  await Promise.all(
    dirs.map(async dir => {
      // uma pasta que já não existe não tem entradas
      const entries = await $.fs.list(dir).catch(() => [])
      for (const entry of entries) {
        const path = `${dir === '/' ? '' : dir}/${entry.name}`
        if (entry.kind !== 'dir' && wanted.has(path))
          snapshot.set(path, `${entry.kind}:${entry.mtimeMs}:${entry.size}`)
      }
    }),
  )

  return snapshot
}

// Estado no disco dos ficheiros em que um comando pode mexer: os do projeto, os dos repositórios
// git para onde o comando aponta, os já marcados e os indicados em `extra`
async function look(
  $: EngineInterface,
  root: string,
  dirs: string[],
  home: string,
  extra: string[],
) {
  // a pasta pessoal e a raiz do disco ficam de fora: listá-las seria demasiado pesado
  const others = dirs.filter(
    dir => dir !== root && !dir.startsWith(`${root}/`) && dir !== home && dir !== '/',
  )
  const lists = await Promise.all(
    [root, ...others].map(async dir => {
      const listing = listFiles($, dir)
      // fora do projeto, uma pasta que não existe é apenas ignorada
      const files = await (dir === root ? listing : listing.catch(() => []))

      return files.map(file => `${dir}/${file}`)
    }),
  )
  // os marcados entram também, para se detetar a eliminação de ficheiros ignorados
  const marked = Object.keys(await read($, marksAtom)).map(key => fullOf(key, root))

  return takeSnapshot($, [...new Set([...lists.flat(), ...marked, ...extra])])
}

// O que mudou entre o antes e o depois de um comando
function changesBetween(before: Map<string, string>, after: Map<string, string>, root: string) {
  const found: [string, Kind][] = []
  for (const [path, signature] of after) {
    const old = before.get(path)
    if (old === undefined) found.push([keyOf(path, root), 'created'])
    else if (old !== signature) found.push([keyOf(path, root), 'changed'])
  }
  for (const path of before.keys()) {
    if (!after.has(path)) found.push([keyOf(path, root), 'deleted'])
  }

  return found
}

type EditDiff = {
  files?: { filePath: string; created?: true; deleted?: true }[]
  changedFiles?: string[]
}

// Os ficheiros que o próprio motor atribui ao comando (só em alguns modos de permissão)
function reportedBy(result: unknown, root: string): [string, Kind][] {
  const diff = (result as { bashEditDiff?: EditDiff } | undefined)?.bashEditDiff
  const kinds = new Map<string, Kind>(
    (diff?.changedFiles ?? []).map(path => [path, 'changed']),
  )
  for (const file of diff?.files ?? []) {
    kinds.set(file.filePath, file.created ? 'created' : file.deleted ? 'deleted' : 'changed')
  }

  return [...kinds].map(([path, kind]) => [keyOf(path, root), kind])
}

let queue: Promise<void> = Promise.resolve()

// Atualiza a lista dos ficheiros da árvore do projeto, sem marcar nada: as marcas vêm só das
// ferramentas desta sessão
async function listProject($: EngineInterface) {
  const root = await baseOf($)
  const listed = await listFiles($, root)
  const snapshot = await takeSnapshot(
    $,
    listed.map(file => `${root}/${file}`),
  )
  const files = [...snapshot.keys()].map(path => keyOf(path, root)).sort()
  const known = await read($, filesAtom)
  if (files.join('\n') !== known.join('\n')) await update($, filesAtom, () => files)
}

async function report($: EngineInterface, error: unknown) {
  await $.ui.status(`árvore do projeto: ${String(error).slice(0, 200)}`)
}

// Uma listagem de cada vez
function refresh($: EngineInterface) {
  queue = queue.then(() => listProject($)).catch(error => report($, error))

  return queue
}

// Esquece a atividade registada
async function forget($: EngineInterface) {
  await update($, marksAtom, () => ({}))
  await update($, openAtom, () => ({}))
  await update($, lastAtom, () => '')
  await update($, openedAtom, () => false)
  await update($, readingAtom, () => [])
  await update($, expandedAtom, () => false)
  await update($, diffAtom, () => '')
}

type Dir = { dirs: Map<string, Dir>; files: string[]; kind?: Kind }

function buildTree(paths: string[], marks: Record<string, Kind>) {
  const tree: Dir = { dirs: new Map(), files: [] }
  for (const path of paths) {
    const parts = path.split('/')
    const name = parts.pop()!
    const kind = marks[path]
    let dir = tree
    for (const part of parts) {
      let child = dir.dirs.get(part)
      if (!child) {
        child = { dirs: new Map(), files: [] }
        dir.dirs.set(part, child)
      }
      dir = child
      if (kind && (!dir.kind || RANK[kind] > RANK[dir.kind])) dir.kind = kind
    }
    dir.files.push(name)
  }

  return tree
}

type Row =
  | { isDir: true; path: string; name: string; depth: number; isOpen: boolean; kind?: Kind }
  | { isDir: false; path: string; name: string; depth: number; kind?: Kind }

function flatten(
  dir: Dir,
  marks: Record<string, Kind>,
  open: Record<string, boolean>,
  prefix = '',
  depth = 0,
): Row[] {
  const byName = (a: string, b: string) => a.localeCompare(b)
  const rows: Row[] = []

  for (const name of [...dir.dirs.keys()].sort(byName)) {
    const child = dir.dirs.get(name)!
    const path = `${prefix}${name}`
    // por omissão só abrem as pastas com atividade
    const isOpen = open[path] ?? child.kind !== undefined
    rows.push({ isDir: true, path, name, depth, isOpen, kind: child.kind })
    if (isOpen) rows.push(...flatten(child, marks, open, `${path}/`, depth + 1))
  }
  for (const name of [...dir.files].sort(byName)) {
    const path = `${prefix}${name}`
    rows.push({ isDir: false, path, name, depth, kind: marks[path] })
  }

  return rows
}

// Chat novo (ex.: "Start new chat" ou /clear): se a lista ainda vier vazia, tenta de novo sem bloquear
function retryRefresh($: EngineInterface) {
  void (async () => {
    for (let n = 0; n < 5 && (await read($, filesAtom)).length === 0; n += 1) {
      await $.clock.sleep(1000)
      await refresh($)
    }
  })().catch(() => undefined)
}

// Último modelo e limites conhecidos: o estado da sessão começa vazio após `/new` e `/clear`, e o
// motor só volta a dar modelo e limites depois da primeira resposta; guardam-se também no armazém
const lastKnown: { model: string; limits: Usage['limits'] } = { model: '', limits: [] }

// Modelo do último passo do loop principal (em modo plano com "Opus Plan Mode" é o Opus, enquanto
// `session.model()` continua a dar o do `/model`); `lastRaw` deteta uma troca feita com `/model`
let stepModel = ''
let lastRaw = ''

// guarda o que a status bar mostra; o desenho lê daqui e redesenha quando muda
async function measure($: EngineInterface): Promise<boolean> {
  // sem dados de uso (anfitrião sem registo de custos, por exemplo) o quadro fica vazio
  const usage = await $.session.usage().catch(() => undefined)
  if (!usage) return false
  const raw = String((await $.session.model().catch(() => '')) ?? '').trim()
  // só aceita nomes de modelo (sem espaços); após `/new` pode vir texto de ajuda ou vazio
  const named = /^[\w.\-[\]/:]+$/.test(raw) ? raw : ''
  if (named && named !== lastRaw) {
    lastRaw = named
    stepModel = ''
  }
  const valid = stepModel || named
  // o `/new` pode reiniciar o módulo: recupera do armazém o que já se conhecia
  if (!lastKnown.model && !lastKnown.limits.length) {
    const saved = (await $.store.get('usage:last').catch(() => undefined)) as
      | typeof lastKnown
      | undefined
    if (saved) Object.assign(lastKnown, saved)
  }
  if (valid) lastKnown.model = valid
  if (usage.rateLimits.length) {
    lastKnown.limits = usage.rateLimits.map(one => ({
      kind: one.kind,
      percent: Math.round(one.percentUsed),
      resetsAt: one.resetsAt,
    }))
  }
  if (valid || usage.rateLimits.length) {
    await $.store.set('usage:last', lastKnown).catch(() => undefined)
  }
  await update($, usageAtom, () => ({
    model: lastKnown.model,
    tokens: usage.context.tokens ?? 0,
    percent: Math.min(100, Math.round(usage.context.percent ?? 0)),
    window: usage.context.window,
    usd: usage.cost ? usage.cost.usd : null,
    limits: lastKnown.limits,
  }))

  return true
}

// O motor não avisa quando o modelo muda (`/model`): vigia-o enquanto a sessão estiver ativa
let watching = false
function watchModel($: EngineInterface) {
  if (watching) return
  watching = true
  void (async () => {
    while (watching) {
      await $.clock.sleep(2000)
      const raw = String((await $.session.model().catch(() => '')) ?? '').trim()
      if (/^[\w.\-[\]/:]+$/.test(raw) && raw !== lastRaw) await measure($)
    }
  })().catch(() => {
    watching = false
  })
}

// Sessão nova (`/new`, `/clear`): os dados de uso podem demorar a existir; repete até aparecerem
function retryMeasure($: EngineInterface) {
  void (async () => {
    for (let n = 0; n < 30; n += 1) {
      if (await measure($)) {
        const now = await read($, usageAtom)
        if (now.model && now.limits.length) return
      }
      await $.clock.sleep(1000)
    }
  })().catch(() => undefined)
}

// claude-sonnet-5-5 -> Sonnet 5.5 (o nome que a status bar mostrava); o que não encaixa fica igual
function modelName(id: string) {
  const found = /^(?:claude-)?([a-z]+)-(\d+)(?:-(\d{1,2}))?(?![\d])/.exec(id)
  if (!found) return id

  return `${found[1]![0]!.toUpperCase()}${found[1]!.slice(1)} ${found[2]}${found[3] ? `.${found[3]}` : ''}`
}

// 1234567 -> 1.234.567
const thousands = (value: number) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')

// tempo até à reposição de um limite: 2d4h, 3h12m ou 15m
function remaining(resetsAt: string | undefined, now: number) {
  if (!resetsAt) return ''
  const seconds = Math.max(0, Math.floor((Date.parse(resetsAt) - now) / 1000))
  if (seconds >= 86400) return `${Math.floor(seconds / 86400)}d${Math.floor((seconds % 86400) / 3600)}h`
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`

  return `${Math.floor(seconds / 60)}m`
}

// verde até 59 %, amarelo até 80 %, vermelho acima, como a barra da status line
const levelColor = (percent: number) =>
  percent > 80 ? MOCHA.red : percent >= 60 ? MOCHA.yellow : MOCHA.green

// contexto: pelo que resta, amarelo aos 80 % e vermelho aos 60 %
const ctxColor = (percent: number) => {
  const left = 100 - percent

  return left <= 60 ? MOCHA.red : left <= 80 ? MOCHA.yellow : MOCHA.green
}

export const register: Register = on => {
  on('session.measure', async ($, e, next) => {
    await measure($)

    return next(e)
  })

  on('session.start', async ($, e, next) => {
    await measure($)
    watchModel($)
    await $.command.register({
      name: 'pm-info',
      description: 'Abre ou fecha o painel com a árvore do projeto',
    })
    await refresh($)
    retryRefresh($)
    // abre o painel logo ao iniciar a sessão
    await openOnce($)

    return next(e)
  })

  // `/clear` e `/resume` trocam de sessão no mesmo processo: a atividade da anterior não passa
  on('session.end', async ($, e, next) => {
    if (e.reason !== 'clear' && e.reason !== 'resume') watching = false
    if (e.reason === 'clear' || e.reason === 'resume') {
      await forget($)
      // O `session.start` não corre ao trocar de sessão no mesmo processo e o estado da sessão
      // nova começa vazio: recarrega a lista depois da troca, senão grava-se no estado antigo
      void (async () => {
        await $.clock.sleep(500)
        await refresh($)
        retryRefresh($)
        retryMeasure($)
      })().catch(() => undefined)
    }

    return next(e)
  })

  on('command.run', { command: 'pm-info' }, async $ => {
    const isUp = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
    if (isUp) {
      await $.ui.close({ id: PANE })

      return { text: 'Painel do projeto fechado.' }
    }
    await $.ui.open({ id: PANE, title: TITLE, backgroundColor: "transparent" })

    return { text: 'Painel do projeto aberto.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const ran = await next(e)
    await countAgents($)
    return ran
  })
  on('agent.report', async ($, e, next) => {
    const ran = await next(e)
    await countAgents($)
    return ran
  })
  // Opus Plan Mode: ao entrar em modo plano o modelo passa a Opus já, sem esperar pelo primeiro passo
  on('state.set', { plugin: 'engine', key: 'mode' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.value === 'plan') {
      if (lastRaw && !/opus/i.test(lastRaw)) stepModel = 'claude-opus-5-6'
    } else stepModel = ''
    await measure($)
    return ran
  })
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (!e.agentId && /^[\w.\-[\]/:]+$/.test(e.model) && e.model !== stepModel) {
      stepModel = e.model
      await measure($)
    }
    return result
  })
  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    await countAgents($)
    return ran
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const root = await baseOf($)
    const cwd = await $.session.cwd()
    const home = (await $.env.get('HOME')) ?? ''
    const target = input.file_path ?? input.notebook_path
    const file = typeof target === 'string' ? absolute(target, cwd, home) : undefined
    const path = file && keyOf(file, root)
    const isWrite = ['Edit', 'Write', 'NotebookEdit'].includes(e.tool)
    const existed = isWrite && file ? await $.fs.exists(file) : false
    // de um comando guarda-se o estado do disco antes de correr
    let shell: (ReturnType<typeof parseCommand> & { before: Map<string, string> }) | undefined
    let published: Published | undefined
    if (isWrite && file) {
      published = await announce($, { isShell: false, dirs: [], paths: [file] })
    }
    if (e.tool === 'Bash' && typeof input.command === 'string') {
      const parsed = parseCommand(input.command, cwd, home)
      published = await announce($, shellScope(root, home, parsed))
      try {
        const before = await look($, root, parsed.dirs, home, parsed.cited)
        shell = { ...parsed, before }
      } catch (error) {
        await report($, error)
      }
    }

    // enquanto o Read corre, o painel mostra o ficheiro que está a ser lido
    const reading = e.tool === 'Read' ? path : undefined
    if (reading) await update($, readingAtom, list => [...list, reading])

    let ran: Awaited<ReturnType<typeof next>> | undefined
    try {
      ran = await next(e)
    } finally {
      // recusada, ou um Edit/Write que falhou: não mexeu em nada
      if (published) {
        const failed = !published.call.isShell && ran?.isError === true
        await settle($, published, ran?.deny !== undefined || failed)
      }
      // há leituras em paralelo: sai só uma ocorrência deste ficheiro
      if (reading) {
        await update($, readingAtom, list => {
          const index = list.indexOf(reading)

          return list.filter((_, one) => one !== index)
        })
      }
    }

    // um comando que falha também pode ter mexido em ficheiros
    if (shell && ran.deny === undefined) {
      const { cited, dirs, before } = shell
      // ficheiros citados num comando (aproximação: contam como lidos)
      const opened = cited.filter(one => before.get(one)?.startsWith('file:'))
      await mark(
        $,
        opened.map(one => [keyOf(one, root), 'read']),
      )
      try {
        const after = await look($, root, dirs, home, [...cited, ...before.keys()])
        // o antes e depois prevalece sobre o que o motor indica
        const changes = new Map([
          ...reportedBy(ran.result, root),
          ...changesBetween(before, after, root),
        ])
        const others = published ? await foreignCalls($, published.call.start) : []
        const mine = new Set(cited)
        await mark(
          $,
          [...changes].filter(([key]) => !isForeign(fullOf(key, root), mine, others)),
        )
      } catch (error) {
        await report($, error)
      }
    }
    // um commit que correu bem: o que estava alterado ou novo e já está limpo passa a "commit"
    if (
      e.tool === 'Bash' &&
      typeof input.command === 'string' &&
      /\bgit\b[^|;&\n]*\bcommit\b/.test(input.command) &&
      ran.deny === undefined &&
      !ran.isError
    ) {
      try {
        await markCommitted($, root)
      } catch (error) {
        await report($, error)
      }
    }
    if (ran.deny === undefined && !ran.isError && path) {
      if (isWrite) await mark($, [[path, existed ? 'changed' : 'created']])
      else if (e.tool === 'Read') await mark($, [[path, 'read']])
    }
    void refresh($)

    return ran
  })

  // o corpo do painel cabe na janela, por isso o scroll é feito aqui: move só o resto,
  // até a uma altura estimada (o render não pode gravar estado; ele próprio limita o deslocamento
  // ao valor exato, por isso uma estimativa por excesso só dá uns toques sem efeito)
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const files = await read($, filesAtom)
    const marks = await read($, marksAtom)
    const rows = new Set([...files, ...Object.keys(marks)]).size
    const rest = 40 + Object.keys(marks).length * 3 + Math.ceil(rows * 2.5)
    // o desenho limita ao valor exato; aqui só se evita acumular scroll sem fim
    const max = Math.max(0, rest * 2)
    await update($, scrollAtom, one => Math.max(0, Math.min(max, one + e.by)))

    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    try {
      return await draw($, e)
    } catch (error) {
      // um erro ao desenhar não pode deixar o painel vazio sem explicação
      const { Box, Text } = $.ui.resolve(e)

      return (
        <Box flexDirection="column">
          <Text color="red">Erro no painel:</Text>
          <Text>{error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)}</Text>
        </Box>
      )
    }
  })
}

// os agentes a trabalhar vêm do motor (também os que correm em background)
async function countAgents($: EngineInterface) {
  try {
    const list = await $.agent.list()
    const total = list.filter(one => ['pending', 'running', 'waiting'].includes(one.status)).length
    await update($, agentsAtom, () => total)
  } catch (error) {
    await report($, error)
  }
}

async function draw($: EngineInterface, e: any) {
  PLAIN = e.surface !== 'terminal'
  const { Box, Text, Button } = $.ui.resolve(e)
  const files = await read($, filesAtom)
  const marks = await read($, marksAtom)
  const open = await read($, openAtom)
  const last = await read($, lastAtom)
  const reading = await read($, readingAtom)
  const expanded = await read($, expandedAtom)
  const picked = await read($, diffAtom)
  // o desenho é puro: não pode gravar a raiz, só lê
  const root = (await read($, baseAtom)) || (await $.session.root())
  const usage = await read($, usageAtom)
  const home0 = (await $.env.get('HOME')) ?? ''
  // taxa guardada pela status line ("AAAA-MM-DD taxa")
  const rate = await $.fs
    .read(`${home0}/.claude/usd_eur_rate`)
    .then(text => Number(String(text).trim().split(/\s+/)[1]) || USD_EUR)
    .catch(() => USD_EUR)
  // um comando recusado pelo motor aparece no lugar do diff, sem partir o painel
  const diffLines =
    picked && marks[picked]
      ? await diffOf($, fullOf(picked, root), marks[picked]).catch(error => [
          `Sem diff disponível: ${String(error).slice(0, 200)}`,
        ])
      : []
  const home = (await $.env.get('HOME')) ?? ''
  // uma leitura em curso passa à frente da última atividade
  const lastLabel = marks[last] === 'read' ? 'Lido' : 'Último'
  // os eliminados ficam fora da árvore
  const all = [...new Set([...files, ...Object.keys(marks)])].filter(
    path => marks[path] !== 'deleted',
  )
  // as chaves absolutas são de ficheiros fora do projeto: aparecem agrupados por pasta
  const inside = all.filter(path => !path.startsWith('/'))
  const outside = all.filter(path => path.startsWith('/')).sort((a, b) => a.localeCompare(b))
  const folders = [...new Set(outside.map(parentOf))].sort((a, b) => a.localeCompare(b))
  const rows = flatten(buildTree(inside, marks), marks, open)
  // linha com fundo da cor do estado e etiqueta à direita; sem estado, texto neutro
  const fileRow = (path: string, name: string, depth: number, kind?: Kind) => (
    <Box key={`file:${path}`} flexDirection="row">
      <Box flexGrow={1} flexShrink={1}>
        <Text wrap="truncate-end">
          <Text dimColor>{'│ '.repeat(depth)}</Text>
          <Text color={kind ? typeOf(name).color : MOCHA.overlay}>
            {typeOf(name).icon}{'  '}
          </Text>
          <Text
            color={kind ? LOOK[kind].color : undefined}
            bold={kind !== undefined}
            inverse={path === last}
            strikethrough={kind === 'deleted'}
          >
            {name}
          </Text>
        </Text>
      </Box>
    </Box>
  )
  const agents = await read($, agentsAtom)
  const kinds: Kind[] = ['read', 'changed', 'created', 'deleted']
  // do mais recente para o mais antigo, com os só lidos depois dos alterados, criados e
  // eliminados, para o limite não os esconder
  const touched = Object.entries(marks)
    .reverse()
    .sort(([, a], [, b]) => Number(a === 'read') - Number(b === 'read'))
  // o limite nunca esconde um eliminado, que não aparece em mais lado nenhum
  const top = touched.filter(([, kind], index) => index < TOP_ROWS || kind === 'deleted')
  const hidden = touched.length - top.length
  const shown = expanded ? touched : top
  // o que entrou num commit conta como novo: as duas têm a mesma cor
  const count = (kind: Kind) =>
    Object.values(marks).filter(one => one === kind || (kind === 'created' && one === 'committed'))
      .length

  const now = await $.clock.now()
  const costEur = usage.usd === null ? null : usage.usd * rate
  const costColor =
    costEur === null
      ? MOCHA.overlay
      : costEur > 10
        ? MOCHA.red
        : costEur > 5
          ? MOCHA.peach
          : costEur > 1
            ? MOCHA.yellow
            : undefined
  // barra de `cells` células: ▰▰▱▱▱
  const meter = (percent: number, cells = 5, colorOf = levelColor, tint = true) => {
    const filled = Math.round((Math.min(percent, 100) * cells) / 100)

    return (
      <Text wrap="truncate">
        <Text color={colorOf(percent)}>{'▰'.repeat(filled)}</Text>
        <Text dimColor>{'▱'.repeat(cells - filled)}</Text>
        <Text color={tint ? colorOf(percent) : undefined}>{` ${percent}%`}</Text>
      </Text>
    )
  }
  const board = (label: string, value: RenderChildren) => (
    <Box key={label} flexDirection="row" justifyContent="space-between" columnGap={1}>
      <Text dimColor>{label}</Text>
      {value}
    </Box>
  )
  const windowLabel: Record<string, string> = { five_hour: '5h', seven_day: '7d' }
  // largura útil do quadro (sem bordas nem margens); as barras encolhem até 4 células para
  // as linhas não partirem
  const inner = Math.floor(((e.props.bodyColumns ?? 40) - 4) * (e.surface === 'terminal' ? 1 : 0.8))
  const clamp = (value: number, max: number) => Math.max(5, Math.min(max, Math.floor(value)))
  const ctxRaw = inner - 15 - (modelName(usage.model) || '…').length - 1
  const ctxCells = clamp(ctxRaw, 10)
  // nem com a barra a 5 células cabe: o ctx passa para uma segunda linha
  const ctxWraps = ctxRaw < 5
  // cada limite: etiqueta (5) + espaço + barra + percentagem (4); o custo pede 9 e é o que se
  // omite quando nem com barras de 4 células cabe tudo na linha
  const n = Math.max(usage.limits.length, 1)
  const cellsFor = (spare: number) => (inner - spare - 2 * (n - 1)) / n - 10
  const showCost = cellsFor(9) >= 5
  const limitCells = clamp(cellsFor(showCost ? 9 : 0), 5)
  // sem custo e com barras a 5 ainda não cabe: os limites partem em duas linhas
  const limitsWrap = cellsFor(0) < 5

  const header = (
    <Box flexShrink={0} flexDirection="column" width="100%" minWidth={0}>
      <Box flexDirection="row" justifyContent="space-between" height={1} paddingX={1}>
        <Text bold color={MOCHA.white}>{`${TITLE} v${VERSION}`}</Text>
        <Button
          key="hide"
          plain
          label="[ Hide ]"
          onPress={async () => {
            await $.ui.close({ id: PANE })
          }}
        />
      </Box>
      <Box
        flexShrink={0}
        flexDirection="column"
        position="relative"
        width="100%"
        minWidth={0}
        borderStyle="round"
        borderColor={MOCHA.surface}
        paddingX={1}
      >
        {/* em painéis estreitos o ctx passa para a linha de baixo em vez de sair da caixa */}
        <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1}>
          <Box flexShrink={1}>
            <Text color={MOCHA.orange} wrap="truncate">
              {modelName(usage.model) || '…'}
            </Text>
          </Box>
          <Box flexShrink={1} overflow="hidden" columnGap={1}>
            <Text dimColor>ctx</Text>
            {meter(usage.percent, ctxCells, ctxColor, false)}
            <Text color={ctxColor(usage.percent)}>{`(${100 - usage.percent}%)`}</Text>
          </Box>
        </Box>
        <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
          <Box flexShrink={1} columnGap={2} flexWrap={limitsWrap ? 'wrap' : 'nowrap'}>
            {usage.limits.map(limit => (
              <Box key={limit.kind} columnGap={1}>
                <Text dimColor>
                  {remaining(limit.resetsAt, now) || (windowLabel[limit.kind] ?? limit.kind)}
                </Text>
                {meter(limit.percent, limitCells)}
              </Box>
            ))}
          </Box>
          {showCost && (
            <Box flexShrink={0}>
              <Text color={costColor} wrap="truncate">
                {costEur === null ? '—' : `${costEur.toFixed(2).replace('.', ',')} €`}
              </Text>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  )
  const rest = (
    <Box flexShrink={0} flexDirection="column" rowGap={e.surface === 'terminal' ? 0 : 1}>
      <Box flexDirection="row" flexWrap="nowrap" columnGap={1}>
        {kinds.map(kind => {
          const total = count(kind)

          return (
            <Box
              flexDirection="column"
              alignItems="center"
              flexGrow={1}
              flexShrink={1}
              borderStyle="round"
              borderColor={LOOK[kind].color}
            >
              <Text
                color={LOOK[kind].color}
                bold={total > 0}
                wrap="truncate"
              >
                {total}
              </Text>
            </Box>
          )
        })}
        <Box
          flexDirection="column"
          alignItems="center"
          flexGrow={1}
          flexShrink={1}
          borderStyle="round"
          borderColor={MOCHA.yellow}
        >
          <Text color={MOCHA.yellow} bold={agents > 0} wrap="truncate">
            {agents}
          </Text>
        </Box>
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor={MOCHA.mauve} paddingX={1}>
        <Box flexDirection="row" columnGap={2}>
          <Text bold color={MOCHA.white} wrap="truncate-end">
            {PLAIN ? '🕘' : '\uf1da'}  Atividade na sessão ({touched.length})
          </Text>
          {hidden > 0 && (
            <Box flexShrink={0}>
              <Button
                key="expand"
                plain
                label={expanded ? '▾ Mostrar menos' : `+ (mais ${hidden})`}
                onPress={async () => {
                  await update($, expandedAtom, () => !expanded)
                }}
              />
            </Box>
          )}
        </Box>
        {touched.length === 0 && <Text dimColor>Nenhum ficheiro lido ou alterado.</Text>}
        {shown.map(([path, kind]) => {
          const name = path.slice(path.lastIndexOf('/') + 1)

          return (
            <Box
              key={`act:${path}`}
              flexDirection="row"
              flexWrap="nowrap"
              height={1}
            >
              <Box flexShrink={0}>
                <Text wrap="truncate-end">
                  <Text color={typeOf(name).color}>
                    {typeOf(name).icon}
                    {'  '}
                  </Text>
                </Text>
              </Box>
              <Box flexShrink={0}>
                <Button
                  key={`pick:${path}`}
                  plain
                  label={name}
                  onPress={async () => {
                    await update($, diffAtom, one => (one === path ? '' : path))
                  }}
                >
                  <Text color={LOOK[kind].color} wrap="truncate-end">
                    {name}
                  </Text>
                </Button>
              </Box>
              <Box flexShrink={1} flexGrow={1}>
                <Text wrap="truncate-end" dimColor>
                  {' '}
                  {short(parentOf(path), home)}
                </Text>
              </Box>
            </Box>
          )
        })}
        {picked !== '' && marks[picked] && (
          <Box flexDirection="column" borderStyle="round" borderColor={MOCHA.surface} paddingX={1}>
            <Box flexDirection="row" columnGap={2}>
              <Text bold wrap="truncate-start">
                Diff: {picked}
              </Text>
              <Button
                plain
                label="✕"
                onPress={async () => {
                  await update($, diffAtom, () => '')
                }}
              />
            </Box>
            {diffLines.map((line, index) => (
              <Text
                key={`diff:${index}`}
                wrap="truncate-end"
                color={
                  line.startsWith('+') && !line.startsWith('+++')
                    ? MOCHA.green
                    : line.startsWith('-') && !line.startsWith('---')
                      ? MOCHA.red
                      : line.startsWith('@@')
                        ? MOCHA.blue
                        : undefined
                }
                dimColor={line.startsWith('---') || line.startsWith('+++')}
              >
                {line}
              </Text>
            ))}
          </Box>
        )}
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor={MOCHA.surface} paddingX={1}>
        <Text bold>
          {FOLDER.open}  {root.split('/').filter(Boolean).slice(-2).join('/') || 'Projeto'}
        </Text>
        {rows.map(row =>
          row.isDir ? (
            <Box key={`row:${row.path}`} flexDirection="row" flexWrap="nowrap">
              <Text dimColor wrap="truncate-end">{'│ '.repeat(row.depth)}</Text>
              <Button
                key={`dir:${row.path}`}
                plain
                label={`${row.isOpen ? '▾' : '▸'} ${row.isOpen ? FOLDER.open : FOLDER.closed}  ${row.name}`}
                onPress={async () => {
                  await update($, openAtom, one => ({ ...one, [row.path]: !row.isOpen }))
                }}
              >
                <Text wrap="truncate-end">
                  {`${row.isOpen ? '▾' : '▸'} ${row.isOpen ? FOLDER.open : FOLDER.closed}  ${row.name}`}
                </Text>
              </Button>
            </Box>
          ) : (
            fileRow(row.path, row.name, row.depth, row.kind)
          ),
        )}
      </Box>
      {outside.length > 0 && (
        <Box flexDirection="column" borderStyle="round" borderColor={MOCHA.surface} paddingX={1}>
          <Text bold>
            {FOLDER.open}  Fora do projeto
          </Text>
          {folders.map(folder => (
            <Box key={`out:${folder}`} flexDirection="column">
              <Text wrap="truncate-start">
                {FOLDER.open}  {short(folder || '/', home)}
              </Text>
              {outside
                .filter(path => parentOf(path) === folder)
                .map(path =>
                  fileRow(path, path.slice(path.lastIndexOf('/') + 1), 1, marks[path]),
                )}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
  // docado, o quadro do topo fica fixo e só o resto faz scroll (ver o hook de ui.scroll)
  const bodyRows = e.props.scroll?.bodyRows
  const isPinned =
    e.props.placement !== 'inline' &&
    e.props.placement !== 'widget' &&
    typeof bodyRows === 'number' &&
    bodyRows > 0
  if (!isPinned) {
    return (
      <Box flexDirection="column" rowGap={e.surface === 'terminal' ? 0 : 1} width="100%" minWidth={0}>
        {header}
        {rest}
      </Box>
    )
  }
  // altura do resto: bordas (2 por caixa), linhas que quebram em painéis estreitos e folga
  const cols = Math.max(10, (e.props.bodyColumns ?? 40) - 4)
  const lines = (width: number) => Math.max(1, Math.ceil(width / cols))
  const gap = e.surface === 'terminal' ? 0 : 1
  const restRows =
    3 +
    2 + lines(30) + Math.max(shown.length, 1) +
    (diffLines.length ? 3 + diffLines.length : 0) +
    2 + 1 + rows.reduce((sum, row) => sum + (row.isDir ? lines(row.depth * 2 + row.name.length + 6) : 1), 0) +
    (outside.length ? 3 + folders.length + outside.length : 0) +
    gap * 4 + 2
  const headerRows = 5 + (ctxWraps ? 1 : 0) + (limitsWrap ? 1 : 0) + gap
  const offset = Math.min(await read($, scrollAtom), Math.max(0, restRows - (bodyRows - headerRows)))

  return (
    <Box flexDirection="column" rowGap={e.surface === 'terminal' ? 0 : 1} height={bodyRows} width="100%" minWidth={0}>
      {header}
      <Box flexGrow={1} flexShrink={1} overflow="hidden">
        <Box flexShrink={0} marginTop={-offset} flexDirection="column" width="100%" minWidth={0}>
          {rest}
        </Box>
      </Box>
    </Box>
  )
}
