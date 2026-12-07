# Padrão visual — rolagem horizontal

Use `HorizontalFadeScrollView` de `components/common/HorizontalFadeScrollView.tsx` em toda nova lista ou carrossel horizontal. Ele preserva os eventos, a referência de rolagem, o snap e o conteúdo original; o fade é desenhado nas extremidades do viewport, não dos itens.

- Superfícies sólidas: gradiente da cor real de fundo para a mesma cor com alpha zero, com sete pontos de uma curva suave em S. Por padrão, usa `COLORS.PRIMARY` (#121212); passe `fadeColor` apenas quando a superfície for diferente.
- Superfícies translúcidas ou com arte variável: `fadeMode="mask"` usa uma máscara de alpha (CSS no web, MaskedView no aplicativo) para revelar o fundo real sem acrescentar uma faixa opaca.
- `fadeWidth` ajusta a extensão em pontos: 28 por padrão, 30 na barra de ferramentas do Mix; em textos pequenos, use uma largura proporcional.
- Só há fade quando existe conteúdo oculto naquela direção. No início, apenas à direita; no meio, ambos; no fim, apenas à esquerda. Não há fade quando tudo cabe no viewport.
- Use `kind="gesture"` para manter o ScrollView de Gesture Handler ou `kind="animated"` com `animatedOffset` para manter animações ligadas ao scroll no driver nativo.
- Em gestos horizontais customizados, use `HorizontalFadeEdges` para overlays sólidos ou `HorizontalFadeMask` para fundos variáveis. Mantenha o fade estacionário e preserve os controles fixos, a seleção e o cursor acima dele.

O contador fixo da régua do Mix preserva seu gradiente original, opaco até 80% e transparente no último quinto. Os fades laterais das listas são complementares a ele. A renderização do estado das bordas só é atualizada quando o conteúdo passa a entrar ou sair da área visível.

Na timeline do Mix, a coluna de mute é uma camada fixa independente do viewport dos clipes. O fade das faixas utiliza o fundo primário e cobre também os contornos de seleção; o cursor e os controles fixos ficam acima dele.

Exemplo:

Para as bordas verticais, use `ScreenEdgeFade` de `components/common/ScreenEdgeFade.tsx`. Ele reutiliza as mesmas sete paradas e a cor primária. O header fica fixo acima da lista, com transição contínua em toda a altura do header e mais 32 pontos abaixo, sem blocos sólidos separados. Reserve a altura do header no conteúdo rolável e no refresh; na Biblioteca ela é medida novamente quando a pesquisa abre ou fecha.

O fade inferior fica acima do conteúdo rolável e abaixo do mini player e da navegação; o gradiente ocupa toda a altura do overlay e termina opaco na borda inferior, sem faixa sólida separada. Mantenha o padding inferior suficiente para que o último item possa sair da região do gradiente. Ambos os fades são decorativos e não recebem toques.

Os modais Openfy usam o mesmo gradiente no header do `SheetFrame`, inclusive nos cards menores, com a cor de fundo do tema Gym e a altura medida do cabeçalho. O player aberto usa a cor base da sua própria superfície (`PLAYER_SURFACE_COLOR`, #242424), com header fixo, transição atrás dos controles no modo de letras e fade inferior independente da rolagem, até a borda do player. O padding inferior considera a área segura e a altura do fade. Os botões e o gesto de fechamento permanecem interativos.

```tsx
<HorizontalFadeScrollView fadeColor={COLORS.PRIMARY} fadeWidth={28}>
  {items}
</HorizontalFadeScrollView>
```
