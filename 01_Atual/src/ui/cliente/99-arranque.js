/* Arranque do painel (ou de uma janela própria ?popup=...).
 * Fica no fim: corre depois de todos os outros ficheiros estarem definidos
 * (as const de 17-transmitir.js, por exemplo, ainda não existiam no 07). */
(async () => {
  const qp = new URLSearchParams(location.search);
  const popMode = qp.get('popup');
  const popPath = qp.get('path');
  if (popMode && popPath) {
    await openStandalonePopup(popMode, popPath);
    return;
  }
  bindDropTargets(document.querySelector('.sidebar'));
  await loadStatus();
  if (!state.loggedIn) {
    await loadList();
    openSettings('account');
  } else {
    const initial = decodeURIComponent(location.pathname || '/');
    await go(initial || '/');
  }
})();
