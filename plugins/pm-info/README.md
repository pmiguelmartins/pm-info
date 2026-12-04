# pm-info

Painel lateral com um resumo dos ficheiros lidos, alterados, criados e eliminados na sessão (os só
lidos no fim) e a árvore do projeto, marcada da mesma forma.

- A `Atividade na sessão` mostra 10 ficheiros (mais os eliminados); `+ (mais N)`, na linha do título, apresenta a lista
  completa e `Mostrar menos` volta a recolhê-la.
- Clicar no nome de um ficheiro da `Atividade na sessão` mostra por baixo as diferenças (`git diff HEAD`;
  nos criados, o ficheiro inteiro); clicar outra vez, ou em `✕`, fecha.
- Durante uma leitura mostra `A ler: <ficheiro>`; terminada, `Lido: <ficheiro>`.
- Só regista a atividade das ferramentas desta sessão (incluindo os subagentes). Alterações feitas por
  outras sessões, pelo editor ou à mão não são marcadas.
- Com várias sessões na mesma pasta, cada uma publica no armazenamento do plugin os ficheiros que
  `Edit`/`Write` vão alterar e as pastas dos comandos `Bash`, para as outras não os marcarem como seus.
  Todas têm de estar a correr a versão 0.5.0 ou posterior.
- Mostra os ficheiros mexidos em qualquer pasta: os de fora do projeto aparecem em `Fora do projeto`.
- `/clear` e `/resume` limpam a atividade registada.
- Abre sozinho ao iniciar a sessão (a partir de 144 colunas); `/pm-info` abre ou fecha.
- Requer uma Nerd Font no terminal. A árvore completa requer um repositório git.
- Depois de editar o código, subir a versão, correr `claude plugin update pm-info@pm-info` e
  `/reload-plugins`.
- Verificar: `claude plugin validate .` e `claude plugin test .`

## Comandos Bash

`Edit`, `Write`, `NotebookEdit` e `Read` indicam o ficheiro. Um comando `Bash` não, por isso o plugin
compara o disco antes e depois de cada comando (projeto, repositórios git apontados por `cd`/`-C`,
caminhos citados no comando e ficheiros já marcados) e junta o diff do motor, quando existe
(`bashEditDiff`, ativo por omissão só nos modos `auto` e `bypassPermissions`). Limites:

- uma alteração feita pelo editor ou à mão enquanto um comando desta sessão corre (incluindo a espera
  pela autorização) pode ser apanhada;
- enquanto um comando de outra sessão corre na mesma pasta, só são marcados os ficheiros que o comando
  desta sessão citar (um formatador sobre uma pasta, por exemplo, pode não aparecer);
- as alterações de um comando em segundo plano feitas depois de ele devolver o controlo não são
  apanhadas;
- fora destes caminhos, um ficheiro mexido por um script sem ser citado pode não aparecer.

## Atualizar

Primeiro atualiza-se o marketplace e só depois o plugin: se só se atualizar o plugin, ele não vê a
versão nova.

### Numa sessão do Claude Code no terminal

1. Escrever `/plugin` e abrir **Marketplaces** → `pm-info` → **Update marketplace**.
2. Voltar atrás e abrir **Installed** → `pm-info` → **Update now**.
3. Correr `/reload-plugins` (ou reiniciar a sessão) para carregar a versão nova.

Para passar a atualizar sozinho: `/plugin` → **Marketplaces** → `pm-info` → **Enable auto-update**
(nos marketplaces de terceiros vem desligado). A partir daí, o Claude Code procura versões novas
sempre que arranca.

### Na app de secretária do Claude (separador Code)

A app de secretária não tem, na documentação, botões para atualizar o marketplace nem o plugin: o
menu **+** → **Plugins** → **Manage plugins** (ou **Customize**/**Plugins** na barra lateral) só
permite ativar, desativar e desinstalar. Como as sessões locais da app, o terminal e a extensão do
VS Code leem os mesmos ficheiros de configuração (`~/.claude`), atualiza-se a partir do terminal:

1. Correr os comandos da secção seguinte (ou os passos de `/plugin` numa sessão no terminal).
2. Na app, abrir uma sessão nova (as que já estavam abertas continuam com a versão antiga).
3. Confirmar em **+** → **Plugins** → **Manage plugins** que o `pm-info` está ativo.

### A partir do terminal

Fora de qualquer sessão:

```sh
claude plugin marketplace update pm-info
claude plugin update pm-info@pm-info
```

Depois, numa sessão que já esteja aberta, correr `/reload-plugins` (ou reiniciá-la). As sessões novas
já arrancam com a versão nova.

### Notas

- Só há atualização quando a `version` de `.claude-plugin/plugin.json` muda: subir sempre a versão.
- Quem atualiza precisa de acesso ao repositório `pmiguelmartins/pm-info` no GitHub (SSH ou token,
  se for privado).
