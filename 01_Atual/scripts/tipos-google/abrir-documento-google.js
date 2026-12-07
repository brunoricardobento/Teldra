// Teldra: abre um atalho .gdoc/.gsheet/.gform/... do Google Drive no navegador.
// O Windows chama este ficheiro com wscript (sem janela) quando se faz duplo clique no atalho.
// O atalho é um pequeno texto JSON com o endereço do documento ("url") ou o "doc_id".
// Só abre endereços https do Google; não descarrega nem grava nada.
var args = WScript.Arguments;
if (args.length > 0) {
  var texto = '';
  try {
    var fso = new ActiveXObject('Scripting.FileSystemObject');
    var f = fso.OpenTextFile(args(0), 1, false, 0);
    texto = f.AtEndOfStream ? '' : f.ReadAll();
    f.Close();
  } catch (e) {}
  var m = /"url"\s*:\s*"([^"]+)"/.exec(texto);
  var endereco = m ? m[1].replace(/\\\//g, '/') : '';
  if (!endereco) {
    var d = /"doc_id"\s*:\s*"([A-Za-z0-9_-]+)"/.exec(texto);
    endereco = d ? 'https://drive.google.com/open?id=' + d[1] : 'https://drive.google.com/';
  }
  if (/^https:\/\/([a-z0-9-]+\.)*google\.com\//i.test(endereco)) {
    new ActiveXObject('Shell.Application').ShellExecute(endereco);
  }
}
