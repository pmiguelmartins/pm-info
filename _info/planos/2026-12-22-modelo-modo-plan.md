# pm-info: mostrar Opus 5.6 ao entrar em modo plan

## Contexto

Ao mudar para o modo plan, o painel do `pm-info` mostra "Opus 5.5". O Claude Code usa o modelo certo:
com `"model": "opusplan"`, as respostas desta sessão, em modo plan, ficaram registadas como
`claude-opus-5-6`.

O rótulo errado vem do `pm-info` 0.13.35. Ao entrar em modo plan, `hooks/register.tsx:764` antecipa o
nome do modelo com um id escrito à mão (`claude-opus-5-5`). O valor só é corrigido no `turn.step`
seguinte, com o modelo real.

Resultado pretendido: o painel mostra "Opus 5.6" logo ao entrar em modo plan.

## Alterações

Repositório: `/Users/pedromartins/Developer/tools/ai/claude/mods/pm-info` (não o backoffice).

1. `plugins/pm-info/hooks/register.tsx:764`: `'claude-opus-5-5'` → `'claude-opus-5-6'`.
2. Subir a versão para `0.13.36` em `plugins/pm-info/hooks/version.ts` e em
   `plugins/pm-info/.claude-plugin/plugin.json`.
3. Guardar este plano em `_info/planos/2026-12-22-modelo-modo-plan.md` nesse repositório.

O id continua fixo no código: terá de ser atualizado quando o `opusplan` passar para um Opus mais novo.
Não é preciso mexer em `~/.claude/settings.json`.

## Verificação

1. Em `plugins/pm-info`: `claude plugin validate .` e `claude plugin test .`
2. Mostrar o diff e a mensagem de commit e pedir confirmação antes do commit e do push
   (o marketplace lê do GitHub, por isso a atualização só chega depois do push).
3. `claude plugin marketplace update pm-info`, `claude plugin update pm-info@pm-info` e `/reload-plugins`.
4. Numa sessão em Sonnet, mudar para o modo plan sem enviar mensagem: o painel deve mostrar "Opus 5.6".
   Ao sair, deve voltar a "Sonnet 5.6".
