// Abre um ficheiro .gdoc/.gsheet/.gform/... do Teldra no navegador (Windows, corre com wscript, sem janela).
// O ficheiro tem o endereço do documento ("url"); se faltar, usa o "doc_id" (formato da app oficial).
var args = WScript.Arguments;
if (args.length > 0) {
  var txt = '';
  try {
    var s = new ActiveXObject('ADODB.Stream');
    s.Type = 2; s.Charset = 'utf-8'; s.Open(); s.LoadFromFile(args(0)); txt = s.ReadText(); s.Close();
  } catch (e) {}
  var m = /"url"\s*:\s*"([^"]+)"/.exec(txt);
  var url = m ? m[1].replace(/\\\//g, '/') : '';
  if (!url) {
    var d = /"doc_id"\s*:\s*"([^"]+)"/.exec(txt);
    url = d ? 'https://drive.google.com/open?id=' + encodeURIComponent(d[1]) : 'https://drive.google.com/';
  }
  if (/^https:\/\//i.test(url)) new ActiveXObject('WScript.Shell').Run('"' + url + '"', 1, false);
}
