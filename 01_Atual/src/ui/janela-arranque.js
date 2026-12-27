/* Janela aberta só para um ficheiro (?popup=…&path=…): o painel nem chega a aparecer. Corre antes de a página ser
 * desenhada; a classe standalone-win só vem no fim, em openStandalonePopup, e até lá via-se o painel completo. */
try {
  const q = new URLSearchParams(location.search);
  if (q.get('popup') && q.get('path')) document.documentElement.classList.add('janela-ficheiro');
} catch {}
