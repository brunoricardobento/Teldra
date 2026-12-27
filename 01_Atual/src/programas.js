'use strict';
/** Ficheiros que o painel não abre no sistema: abrir era correr o que lá está (imagens de disco e jogos ficam de fora). */
// O que o sistema executa, em vez de abrir num programa. O Windows ignora pontos e espaços no fim do nome.
const PROGRAMAS = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|psd1|ps1xml|vbs|vbe|vb|js|jse|mjs|cjs|ws|wsf|wsh|wsc|sct|hta|msi|msp|msix|msixbundle|appx|appxbundle|appinstaller|application|appref-ms|gadget|cpl|msc|dll|ocx|sys|drv|inf|reg|rgs|lnk|url|website|scf|library-ms|search-ms|settingcontent-ms|diagcab|chm|hlp|jar|jnlp|py|pyw|pyc|pyz|pl|rb|sh|bash|run|elf|appimage|desktop|deb|rpm|command|app|workflow|terminal|xll|wll)[. ]*$/i;
function ehPrograma(nome) { return PROGRAMAS.test(String(nome || '')); }

module.exports = { ehPrograma };
