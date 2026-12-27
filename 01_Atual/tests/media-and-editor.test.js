'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { iniciarFake } = require('../server');
const { normalizarConfigCache } = require('../src/cache-manager');
const { encontrarFerramentaMedia, deslocarVtt, listarFaixasEmbutidas, extrairFaixaEmbutidaVtt } = require('../src/media-subs');
const { tipoDocumento, lerDocumento, gerarDocumento, criarDocumentoVazio } = require('../src/office-editor');
const { renderUi } = require('../src/ui');

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-med-ed-'));
  let srv = null;
  try {
    // 1. Cache 8G / 16G normalization
    {
      assert.strictEqual(normalizarConfigCache({ vfsMaxSize: '8G' }).vfsMaxSize, '8G');
      assert.strictEqual(normalizarConfigCache({ vfsMaxSize: '16G' }).vfsMaxSize, '16G');
      assert.strictEqual(normalizarConfigCache({ previasMaxMb: 4096 }).previasMaxMb, 4096);
    }

    // 2. Office Editor round-trip unit tests (.txt, .docx, .xlsx, .pptx)
    {
      assert.strictEqual(tipoDocumento('notas.txt'), 'text');
      assert.strictEqual(tipoDocumento('relatorio.docx'), 'docx');
      assert.strictEqual(tipoDocumento('orcamento.xlsx'), 'xlsx');
      assert.strictEqual(tipoDocumento('slides.pptx'), 'pptx');
      assert.strictEqual(tipoDocumento('filme.mkv'), null);

      const docxBuf = await gerarDocumento({ html: '<h1>Relatório</h1><p>Texto em <b>negrito</b> e <i>itálico</i>.</p>' }, 'relatorio.docx');
      const docxRead = await lerDocumento(docxBuf, 'relatorio.docx');
      assert.strictEqual(docxRead.kind, 'docx');
      assert.ok(docxRead.html.includes('Relatório') && docxRead.html.includes('negrito'));

      const xlsxBuf = await gerarDocumento({ sheets: [{ name: 'Vendas', rows: [['Produto', 'Qtd'], ['Disco', 42]] }] }, 'orcamento.xlsx');
      const xlsxRead = await lerDocumento(xlsxBuf, 'orcamento.xlsx');
      assert.strictEqual(xlsxRead.kind, 'xlsx');
      assert.strictEqual(xlsxRead.sheets[0].name, 'Vendas');
      assert.strictEqual(xlsxRead.sheets[0].rows[1][0], 'Disco');
      assert.strictEqual(Number(xlsxRead.sheets[0].rows[1][1]), 42);

      // Datas: o painel recebe o número da célula em .xlsx, .xls e .ods (a xlsx 0.20 dava Date nos .ods).
      const XLSX = require('xlsx');
      const [maior, menor] = XLSX.version.split('.').map(Number);
      assert.ok(maior > 0 || menor > 20 || XLSX.version === '0.20.2' || XLSX.version === '0.20.3', 'xlsx com falhas conhecidas: ' + XLSX.version);
      const wbData = XLSX.utils.book_new();
      const wsData = XLSX.utils.aoa_to_sheet([['Data', 'Valor'], [45000, 1.25]]);
      wsData.A2.z = 'dd/mm/yyyy';
      XLSX.utils.book_append_sheet(wbData, wsData, 'Datas');
      for (const [bookType, ext] of [['xlsx', '.xlsx'], ['biff8', '.xls'], ['ods', '.ods']]) {
        const lido = await lerDocumento(XLSX.write(wbData, { type: 'buffer', bookType }), 'datas' + ext);
        assert.deepStrictEqual(lido.sheets[0].rows, [['Data', 'Valor'], [45000, 1.25]], 'datas em ' + ext);
      }

      const pptxBuf = await gerarDocumento({ slides: [{ title: 'Capa', text: 'Linha 1\nLinha 2' }, { title: 'Fim', text: 'Obrigado!' }] }, 'slides.pptx');
      const pptxRead = await lerDocumento(pptxBuf, 'slides.pptx');
      assert.strictEqual(pptxRead.kind, 'pptx');
      assert.strictEqual(pptxRead.slides.length, 2);
      assert.strictEqual(pptxRead.slides[0].title, 'Capa');
      assert.ok(pptxRead.slides[0].text.includes('Linha 2'));
      assert.strictEqual(pptxRead.slides[1].title, 'Fim');
    }

    // 3. VTT offset shift (HH:MM:SS.mmm e MM:SS.mmm do ffmpeg)
    {
      const shifted = deslocarVtt('WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nOlá!\n', 1.5);
      assert.ok(shifted.includes('00:00:03.500 --> 00:00:06.500'));
      const shiftedShort = deslocarVtt('WEBVTT\n\n00:29.500 --> 00:33.000\nCurto!\n', 120);
      assert.ok(shiftedShort.includes('00:02:29.500 --> 00:02:33.000'));
    }

    // 4. End-to-end API tests: /_api/doc/create, /_api/doc/read, /_api/doc/save, /_api/sync/pause, /_api/transfer/cancel
    const token = 'test-med-token';
    const ctx = await iniciarFake({ token, porta: 0 });
    srv = ctx.server;
    const base = `http://127.0.0.1:${srv.port}`;
    const hdr = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    {
      const rCreate = await (await fetch(`${base}/_api/doc/create`, {
        method: 'POST', headers: hdr, body: JSON.stringify({ path: '/Relatorio.docx', kind: 'docx', title: 'Plano 2026' }),
      })).json();
      assert.strictEqual(rCreate.ok, true);

      const rRead = await (await fetch(`${base}/_api/doc/read?path=/Relatorio.docx`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.strictEqual(rRead.kind, 'docx');
      assert.ok(rRead.html.includes('Plano 2026'));

      const rSave = await (await fetch(`${base}/_api/doc/save`, {
        method: 'POST', headers: hdr, body: JSON.stringify({ path: '/Relatorio.docx', kind: 'docx', html: '<h1>Editado!</h1><p>Guardado em tempo real.</p>' }),
      })).json();
      assert.strictEqual(rSave.ok, true);

      const rRead2 = await (await fetch(`${base}/_api/doc/read?path=/Relatorio.docx`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.ok(rRead2.html.includes('Editado!') && rRead2.html.includes('Guardado em tempo real.'));

      // Pause / Resume sync
      // Música: etiquetas e capa embutida pelo servidor; sem capa embutida, cover.jpg da pasta
      {
        const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80, 9)]);
        const fr = (id, d) => { const h = Buffer.alloc(10); h.write(id); h.writeUInt32BE(d.length, 4); return Buffer.concat([h, d]); };
        const corpo = Buffer.concat([fr('TIT2', Buffer.from('\u0003Canção', 'utf8')), fr('TPE1', Buffer.from('\u0000Banda')), fr('APIC', Buffer.concat([Buffer.from('\u0000image/jpeg\u0000\u0003\u0000'), jpg]))]);
        const n = corpo.length, ss = Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
        const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), ss, corpo, Buffer.alloc(2000, 1)]);
        const put = (p, b) => fetch(base + p, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: b });
        await fetch(base + '/Musica/', { method: 'MKCOL', headers: { Authorization: `Bearer ${token}` } });
        assert.ok((await put('/Musica/a.mp3', mp3)).ok);
        assert.ok((await put('/Musica/b.mp3', Buffer.alloc(3000, 2))).ok);
        assert.ok((await put('/Musica/cover.jpg', jpg)).ok);
        const ai = await (await fetch(`${base}/_api/audio-info?path=${encodeURIComponent('/Musica/a.mp3')}`, { headers: { Authorization: `Bearer ${token}` } })).json();
        assert.deepStrictEqual([ai.titulo, ai.artista, ai.capa], ['Canção', 'Banda', 'embutida']);
        const rc = await fetch(`${base}/_api/audio-capa?path=${encodeURIComponent('/Musica/a.mp3')}`, { headers: { Authorization: `Bearer ${token}` } });
        assert.strictEqual(rc.headers.get('content-type'), 'image/jpeg');
        assert.ok(Buffer.from(await rc.arrayBuffer()).equals(jpg));
        const bi = await (await fetch(`${base}/_api/audio-info?path=${encodeURIComponent('/Musica/b.mp3')}`, { headers: { Authorization: `Bearer ${token}` } })).json();
        assert.deepStrictEqual([bi.capa, bi.capaNome], ['pasta', 'cover.jpg']);
        console.log('  [PASS] Música: etiquetas e capa embutida pelo servidor; cover.jpg da pasta');
        // Miniaturas pelo servidor: capa da música, texto em SVG, imagem pequena inteira; 404 sem capa
        const mini = (p) => fetch(`${base}/_api/miniatura?path=${encodeURIComponent(p)}`, { headers: { Authorization: `Bearer ${token}` } });
        const m1 = await mini('/Musica/a.mp3');
        assert.ok(m1.ok && Buffer.from(await m1.arrayBuffer()).equals(jpg), 'miniatura da música = capa');
        assert.strictEqual((await mini('/Musica/b.mp3')).status, 404);
        assert.ok((await put('/Musica/letra.txt', Buffer.from('Primeira linha\nSegunda'))).ok);
        const m2 = await mini('/Musica/letra.txt');
        assert.strictEqual(m2.headers.get('content-type'), 'image/svg+xml');
        assert.ok((await m2.text()).includes('Primeira linha'));
        const m3 = await mini('/Musica/cover.jpg');
        assert.ok(m3.ok && Buffer.from(await m3.arrayBuffer()).equals(jpg), 'imagem pequena vai inteira');
        console.log('  [PASS] Miniaturas pelo servidor: capa, texto e imagem');
      }

      const rPause = await (await fetch(`${base}/_api/sync/pause`, { method: 'POST', headers: hdr, body: JSON.stringify({ paused: true }) })).json();
      assert.strictEqual(rPause.syncPaused, true);
      const st1 = await (await fetch(`${base}/_api/status`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.strictEqual(st1.syncPaused, true);
      await fetch(`${base}/_api/sync/pause`, { method: 'POST', headers: hdr, body: JSON.stringify({ paused: false }) });

      // Cancel transfer API
      const t = srv._track('baixando', 'fake.bin', 1000, () => {});
      const rCan = await (await fetch(`${base}/_api/transfer/cancel`, { method: 'POST', headers: hdr, body: JSON.stringify({ id: t.id }) })).json();
      assert.strictEqual(rCan.cancelled, 1);
      assert.strictEqual(srv.active.size, 0);

      // Copiar e colar dentro do Teldra: /_api/batch action 'copy' (com nome livre « (cópia)»)
      await fetch(`${base}/_api/mkdir`, { method: 'POST', headers: hdr, body: JSON.stringify({ path: '/Copias' }) });
      const rCp = await (await fetch(`${base}/_api/batch`, { method: 'POST', headers: hdr, body: JSON.stringify({ action: 'copy', paths: ['/Relatorio.docx'], destDir: '/Copias' }) })).json();
      assert.strictEqual(rCp.done, 1, JSON.stringify(rCp));
      const rCpRead = await (await fetch(`${base}/_api/doc/read?path=/Copias/Relatorio.docx`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.ok(rCpRead.html && rCpRead.html.includes('Editado!'), 'A cópia tem o mesmo conteúdo');
      const rCp2 = await (await fetch(`${base}/_api/batch`, { method: 'POST', headers: hdr, body: JSON.stringify({ action: 'copy', paths: ['/Relatorio.docx', '/Copias'], destDir: '/' }) })).json();
      assert.strictEqual(rCp2.done, 2, JSON.stringify(rCp2));
      assert.ok(srv.index.get('/Relatorio (cópia).docx') && srv.index.get('/Copias (cópia)/Relatorio.docx'), 'Cópias com nome livre, pastas inteiras');
      const rCp3 = await (await fetch(`${base}/_api/batch`, { method: 'POST', headers: hdr, body: JSON.stringify({ action: 'copy', paths: ['/Copias'], destDir: '/Copias' }) })).json();
      assert.strictEqual(rCp3.done, 0, 'Não copia uma pasta para dentro dela própria');

      // Conflitos (05/12): verificar, Saltar / Manter os dois / Substituir, pastas juntam-se
      const post = async (url, corpo) => (await fetch(`${base}${url}`, { method: 'POST', headers: hdr, body: JSON.stringify(corpo) })).json();
      const vConf = await post('/_api/conflitos', { destDir: '/Copias', itens: [{ rel: 'Relatorio.docx', tamanho: 1, mtime: Date.now() }, { rel: 'Novo.txt', tamanho: 3 }] });
      assert.deepStrictEqual(vConf.conflitos.map((c) => c.rel), ['Relatorio.docx']);
      await post('/_api/mkdir', { path: '/Destino' });
      await post('/_api/batch', { action: 'copy', paths: ['/Copias'], destDir: '/Destino' });
      const vDup = await post('/_api/batch', { action: 'copy', verificar: true, paths: ['/Copias'], destDir: '/Destino' });
      assert.deepStrictEqual(vDup.conflitos.map((c) => c.rel), ['Copias/Relatorio.docx'], 'conflito dentro da pasta');
      assert.strictEqual(vDup.conflitos[0].igual, true, 'mesmo tamanho e cópia no disco não mais antiga');
      const rSalta = await post('/_api/batch', { action: 'copy', paths: ['/Copias'], destDir: '/Destino', conflito: { decisoes: { 'Copias/Relatorio.docx': 'saltar' } } });
      assert.strictEqual(rSalta.done, 1);
      assert.ok(!srv.index.get('/Destino/Copias (cópia)'), 'a pasta junta-se, não fica «(cópia)»');
      await post('/_api/batch', { action: 'copy', paths: ['/Copias'], destDir: '/Destino', conflito: { decisoes: { 'Copias/Relatorio.docx': 'manter' } } });
      assert.ok(srv.index.get('/Destino/Copias/Relatorio (cópia).docx'), 'Manter os dois');
      const antes = srv.index.list('/Destino/Copias').length;
      await post('/_api/batch', { action: 'copy', paths: ['/Copias'], destDir: '/Destino', conflito: { padrao: 'substituir' } });
      assert.strictEqual(srv.index.list('/Destino/Copias').length, antes, 'Substituir não acrescenta ficheiros');
      const upSalta = await (await fetch(`${base}/_api/upload?path=${encodeURIComponent('/Destino/Copias/Relatorio.docx')}&conflito=saltar`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: Buffer.from('x') })).json();
      assert.strictEqual(upSalta.saltado, true);
      const upManter = await (await fetch(`${base}/_api/upload?path=${encodeURIComponent('/Destino/Copias/Relatorio.docx')}&conflito=manter`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: Buffer.from('xyz') })).json();
      assert.ok(upManter.ok && srv.index.get('/Destino/Copias/Relatorio (cópia 2).docx'), JSON.stringify(upManter));

      // 05/12 (teste do Bruno): copiar um igual que está noutra pasta é saltado e a resposta diz quantos
      const rSaltaIg = await post('/_api/batch', { action: 'copy', paths: ['/Copias/Relatorio.docx'], destDir: '/Destino/Copias', conflito: { decisoes: { 'Relatorio.docx': 'saltar' } } });
      assert.strictEqual(rSaltaIg.saltados, 1, JSON.stringify(rSaltaIg));
      // Mover também pergunta: antes substituía sem perguntar
      await post('/_api/mkdir', { path: '/MovA' });
      await post('/_api/batch', { action: 'copy', paths: ['/Relatorio.docx'], destDir: '/MovA' });
      const vMov = await post('/_api/batch', { action: 'move', verificar: true, paths: ['/MovA/Relatorio.docx'], destDir: '/Copias' });
      assert.deepStrictEqual(vMov.conflitos.map((c) => c.rel), ['Relatorio.docx'], JSON.stringify(vMov));
      const nCopias = srv.index.list('/Copias').length;
      const rMovSalta = await post('/_api/batch', { action: 'move', paths: ['/MovA/Relatorio.docx'], destDir: '/Copias', conflito: { decisoes: { 'Relatorio.docx': 'saltar' } } });
      assert.strictEqual(rMovSalta.saltados, 1);
      assert.ok(srv.index.get('/MovA/Relatorio.docx'), 'saltado fica onde estava');
      await post('/_api/batch', { action: 'move', paths: ['/MovA/Relatorio.docx'], destDir: '/Copias', conflito: { decisoes: { 'Relatorio.docx': 'manter' } } });
      assert.ok(!srv.index.get('/MovA/Relatorio.docx') && srv.index.list('/Copias').length === nCopias + 1, 'Manter os dois ao mover');
      // Sem decisão (ou mover pastas com o mesmo nome) nunca se perde um ficheiro: a pasta junta-se
      await post('/_api/mkdir', { path: '/MovB/Copias' });
      await post('/_api/batch', { action: 'copy', paths: ['/Relatorio.docx'], destDir: '/MovB/Copias' });
      const rMovPasta = await post('/_api/batch', { action: 'move', paths: ['/MovB/Copias'], destDir: '/' });
      assert.strictEqual(rMovPasta.done, 1, JSON.stringify(rMovPasta));
      assert.ok(!srv.index.get('/MovB/Copias') && srv.index.list('/Copias').length === nCopias + 2, 'pasta juntou-se e o ficheiro ficou com «(cópia)»');
      await post('/_api/mkdir', { path: '/MovC' });
      await post('/_api/batch', { action: 'copy', paths: ['/Relatorio.docx'], destDir: '/MovC' });
      await post('/_api/batch', { action: 'move', paths: ['/MovC/Relatorio.docx'], destDir: '/Copias', conflito: { padrao: 'substituir' } });
      assert.ok(!srv.index.get('/MovC/Relatorio.docx') && srv.index.list('/Copias').length === nCopias + 2, 'Substituir ao mover');
      // Pasta arrastada do PC: o envio cria as subpastas que faltam
      const upFundo = await (await fetch(`${base}/_api/upload?path=${encodeURIComponent('/Arrastada/Sub/b.txt')}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: Buffer.from('abc') })).json();
      assert.ok(upFundo.ok && srv.index.get('/Arrastada/Sub/b.txt'), JSON.stringify(upFundo));
      // Cancelar uma operação: para antes do ficheiro seguinte e aparece em /_api/transferencias enquanto corre
      let vistoNaLista = false;
      const rOp = await srv._comOperacao('opTeste', 'A copiar', 1, async () => {
        vistoNaLista = (await (await fetch(`${base}/_api/transferencias`, { headers: { Authorization: `Bearer ${token}` } })).json()).operacoes.some((o) => o.id === 'opTeste');
        await post('/_api/operacao/cancelar', { id: 'opTeste' });
        return srv._copiarMulti('/Relatorio.docx', '/Copias', { padrao: 'manter' });
      }).catch((e) => e.code);
      assert.strictEqual(rOp, 'ECANCELADO');
      assert.ok(vistoNaLista, 'a operação aparece no painel');
      assert.ok(!srv._listaOperacoes().length, 'e sai da lista no fim');
      const rBatchOp = await post('/_api/batch', { action: 'copy', paths: ['/Relatorio.docx'], destDir: '/MovA', opId: 'opB' });
      assert.strictEqual(rBatchOp.done, 1, JSON.stringify(rBatchOp));
      // Renomear para um nome que já existe dá erro em vez de esconder o outro
      const rRen = await fetch(`${base}/_api/rename`, { method: 'POST', headers: hdr, body: JSON.stringify({ from: '/Copias/Relatorio (cópia).docx', to: '/Copias/Relatorio.docx' }) });
      assert.strictEqual(rRen.status, 409);

      // Panorama dos envios: lote, fila de outras fontes e /_api/transferencias
      const envios = require('../src/envios');
      const desligar = envios.registarFonteFila(() => [{ nome: 'a.mkv', caminho: '/x/a.mkv', bytes: 1000, origem: 'sincronizacao', par: 'Fotos' }]);
      const tE = srv._track('enviando (Telegram td1:)', 'b.bin', 500); tE.done = 250;
      const pano = (await (await fetch(`${base}/_api/transferencias`, { headers: { Authorization: `Bearer ${token}` } })).json()).envios;
      assert.ok(pano && pano.ficheirosTotal >= 2 && pano.fila.some((f) => f.nome === 'a.mkv') && pano.emCurso.some((t) => t.nome === 'b.bin'), JSON.stringify(pano));
      assert.ok(pano.bytesTotal >= 1500 && pano.bytesFeitos >= 250);
      tE.done = 500; srv._untrack(tE); desligar();
      const pano2 = await envios.panorama();
      assert.ok(pano2 && pano2.terminado && pano2.ficheirosFeitos >= 1, JSON.stringify(pano2));
      const { urisParaCaminhos } = require('../src/area-transferencia');
      assert.deepStrictEqual(urisParaCaminhos('copy\nfile:///home/bruno/V%C3%ADdeos/a%20b.mkv\nfile:///home/bruno/Pasta\n'), ['/home/bruno/Vídeos/a b.mkv', '/home/bruno/Pasta']);
      assert.deepStrictEqual(urisParaCaminhos('# comentário\r\nfile:///tmp/x.png\r\nhttps://exemplo.pt/y'), ['/tmp/x.png']);
    }

    // 5. Embedded MKV subtitle test using auto-discovered ffmpeg/ffprobe (if installed on host)
    const ffmpeg = encontrarFerramentaMedia('ffmpeg');
    const ffprobe = encontrarFerramentaMedia('ffprobe');
    if (ffmpeg && ffprobe) {
      const srtFile = path.join(tmpDir, 'pt.srt');
      const mkvFile = path.join(tmpDir, 'mini.mkv');
      fs.writeFileSync(srtFile, '1\n00:00:00,200 --> 00:00:01,200\nLegenda embutida PT!\n', 'utf8');
      const gen = spawnSync(ffmpeg, [
        '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1',
        '-i', srtFile,
        '-c:v', 'libx264', '-c:s', 'srt',
        '-metadata:s:s:0', 'language=por',
        '-metadata:s:s:0', 'title=COMPLETA PT-BR',
        mkvFile,
      ], { windowsHide: true, encoding: 'utf8' });
      if (gen.status === 0 && fs.existsSync(mkvFile)) {
        const probe = await listarFaixasEmbutidas(mkvFile, '', 'test-mini');
        assert.strictEqual(probe.available, true);
        assert.strictEqual(probe.tracks.length, 1);
        assert.ok(probe.tracks[0].label.includes('COMPLETA PT-BR'));

        const vtt = await extrairFaixaEmbutidaVtt({ videoUrl: mkvFile, authHeader: '', subIndex: 0, offsetSec: 0, cacheKey: 'test-mini', cacheDir: tmpDir });
        assert.ok(vtt.includes('WEBVTT') && vtt.includes('Legenda embutida PT!'));
        const vttWin = await extrairFaixaEmbutidaVtt({ videoUrl: mkvFile, authHeader: '', subIndex: 0, offsetSec: 0, startSec: 0, durSec: 2, cacheKey: 'test-mini', cacheDir: tmpDir });
        assert.ok(vttWin.includes('WEBVTT') && vttWin.includes('Legenda embutida PT!'));
        console.log(`  [PASS] Legendas embutidas MKV detetadas e extraídas via ${path.basename(ffmpeg)} (${ffmpeg})`);
      }
    } else {
      console.log('  [INFO] ffmpeg/ffprobe não instalado neste ambiente (teste de extração saltado).');
    }

    // 6. Valida sintaxe JS da UI com todas as novas funcionalidades
    {
      const html = renderUi();
      assert.ok(html.includes('id="btnPauseSync"') && html.includes('id="docEditorModal"'));
      assert.ok(html.includes('class="vid-hit"') && html.includes('5000'));
      assert.ok(html.includes('⏮ Anterior') && html.includes('Seguinte ⏭'));
      assert.ok(html.includes('onPreviewBackdropClick') && html.includes('minimizeMediaModal') && html.includes('id="videoMiniDock"'));
      assert.ok(html.includes('id="ccPopover"') && html.includes('pop.classList.toggle(\'show\', next)'));
      assert.ok(html.includes('id="vidCtxMenu"') && html.includes('openVideoCtx') && html.includes('stop-red'));
      assert.ok(html.includes('setSubSizePreset') && html.includes('stepSubLine') && !html.includes('class="sub-panel"'));
      // Triagem do clique direito (05/12): copiar/colar, atalhos, alterar letra; sem vistas nem Sincronizar/Sobre no menu
      assert.ok(html.includes('function copiarItens') && html.includes('function colar(') && html.includes("addEventListener('paste'") && html.includes("k === 't'"));
      assert.ok(html.includes('/_api/area-transferencia') && html.includes('/_api/colar-sistema') && html.includes("action: 'copy'"));
      assert.ok(html.includes('id="conflitoModal"') && html.includes('function perguntarConflitos') && html.includes('/_api/transferencias') && html.includes('function renderTray') && html.includes('tdd_tray_aberto'));
      assert.ok(!html.includes('if (state.pendingUpload || (state.status?.active?.length)) loadStatus()'), 'a vigia das transferências não pára entre ficheiros');
      assert.ok(html.includes('id="canalFormatarModal"') && html.includes('abrirFormatarCanal') && html.includes('/_api/canais/formatar') && html.includes('id="canalFormatarChave"'));
      assert.ok(html.includes('id="letraModal"') && html.includes('Alterar letra da unidade') && html.includes('reservadaAtivo'));
      assert.ok(!html.includes('itensMenuVista') && !html.includes("texto: 'Sincronizar agora'") && !html.includes("texto: 'Sobre'"));
      // Menu de legendas: posição e atraso editáveis à mão, valores guardados para a próxima vez
      assert.ok(html.includes('id="subLineInp"') && html.includes('setSubLine(this.value)') && html.includes('id="subOffInp"') && html.includes('setSubOffset(this.value)'));
      assert.ok(html.includes("localStorage.setItem('tdd_sub_offset'") && html.includes("localStorage.getItem('tdd_sub_offset')") && html.includes("'tdd_sub_choice'") && html.includes('resetSubPrefs'));
      assert.ok(html.includes('openInBrowser') && html.includes('openStandaloneDocWindow') && html.includes('openStandalonePopup'));
      assert.ok(html.includes('openInternalWindow') && html.includes('Abrir com janela interna'));
      assert.ok(html.includes('toggleTreeFolder') && html.includes('nav-tree-grp') && html.includes('toggleWindowMaximize'));
      assert.ok(html.includes('preferInternalAsDefault') && html.includes('isPlainTextDocName'));
      assert.ok(!html.includes('id="btnDocMax"') && html.includes('id="pvMaxBtn"'));
      assert.ok(html.includes('id="winPlayBtn"') && html.includes('id="ovSpeed"') && html.includes('enterpictureinpicture') && html.includes('vid-pip-host'));
      assert.ok(html.includes("st.state === 'preparing'"));
      const { TELDRA_NOME, TELDRA_VERSAO, TELDRA_DESCRICAO, sistemaOperativoLegivel } = require('../src/app-info');
      assert.ok(html.includes(`<title>${TELDRA_NOME}</title>`) && html.includes(`<h1>${TELDRA_NOME}</h1>`));
      assert.ok(html.includes('id="aboutModal"') && html.includes('openAbout') && html.includes(TELDRA_DESCRICAO));
      assert.ok(html.includes(TELDRA_VERSAO) && html.includes(sistemaOperativoLegivel()));
      assert.strictEqual(html.split(TELDRA_DESCRICAO).length - 1, 1, 'Descrição oficial deve aparecer apenas uma vez na UI (modal Sobre)');
      const readmeTxt = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
      const descricaoEn = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'idiomas', 'en.json'), 'utf8'))[TELDRA_DESCRICAO];
      assert.ok(descricaoEn && readmeTxt.startsWith(`# ${TELDRA_NOME}\n\n${descricaoEn}`), 'o README publicado está em inglês');
      const m = /<script>([\s\S]*?)<\/script>/.exec(html);
      assert.ok(m);
      new Function(m[1]);
    }

    {
      // Vídeo não lido: escolha guardada «sistema» abre fora sem aviso; texto sem promessas; medição da conversão
      const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '11-video-compat.js'), 'utf8');
      assert.ok(!js.includes('adapta-o sozinho'), 'o aviso não promete adaptar o vídeo');
      assert.ok(js.includes("if (prefVideoNaoLido() === 'sistema') return videoAbrirNoSistemaEFechar(it);"));
      assert.ok(js.includes('function videoCompatMedir(') && js.includes('não consegue converter este vídeo a tempo'));
      assert.ok(js.includes('MEDIR_MAX_PERDIDAS') && js.includes('getVideoPlaybackQuality'));
      console.log('  [PASS] Vídeo não lido: escolha guardada sem aviso, texto neutro e medição da conversão');
      const leitor = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '05-leitor.js'), 'utf8');
      assert.ok(leitor.includes("if (item.category === 'audio' && player.kind === 'audio' && player.minimized)"), 'música nova com o leitor minimizado fica minimizada');
      assert.ok(leitor.includes('function playerStopVideo() { stopPlayer({ pararTv: true }); }'), 'o Stop fecha o leitor (e, a transmitir, para a TV)');
      assert.ok(leitor.includes('function closePreview() { stopPlayer(); }'), 'o ✕ fecha e para: nunca encolhe');
      assert.ok(require('../src/ui').renderUi().includes('id="pvMinBtn" style="display:none" onclick="minimizarLeitor()"') && leitor.includes("document.getElementById('pvMinBtn').style.display = '';"), 'Minimizar no vídeo e na música');
      const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'estilos.css'), 'utf8');
      const largura = /#previewModal \.modal\.wide:has\(\.p-row\)\{max-width:(\d+)px\}/.exec(css);
      assert.ok(largura && Number(largura[1]) >= 1130, 'leitor: os botões cabem numa linha nas 8 línguas (medido no Edge: 1067 px + 60 de margens)');
      assert.ok(leitor.includes('new ResizeObserver(empilharTransferencias)') && css.includes('bottom:max(82px,var(--topo-canto,0px))'), 'as transferências ficam por cima da janela pequena do vídeo, sem se taparem');
      const pip = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', '23-pip-sistema.js'), 'utf8');
      const ordem = ['await abrirPipSistema()', 'await el.requestPictureInPicture()', 'encolherVideoCanto()'].map((x) => pip.indexOf(x));
      assert.ok(ordem[0] > 0 && ordem[0] < ordem[1] && ordem[1] < ordem[2], 'Minimizar um vídeo: janela do sistema, depois o PiP simples, e só no fim o canto do painel');
      assert.ok(/addEventListener\('pagehide'.*recolherPipSistema\(\); restoreMediaModal\(\)/.test(pip), 'fechar a janela do sistema traz o vídeo de volta ao leitor');
      assert.ok(/function stopPlayer\([\s\S]*?recolherPipSistema\(\);/.test(leitor), 'fechar o leitor fecha também a janela do sistema');
      for (const f of fs.readdirSync(path.join(__dirname, '..', 'src', 'ui', 'cliente')).filter((n) => n !== '23-pip-sistema.js')) {
        const js2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'cliente', f), 'utf8');
        assert.ok(!/document\.getElementById\('(vidEl|videoStage|vidHud|subSelect|ccPopover|vidAviso)'\)/.test(js2), f + ': os elementos do vídeo procuram-se com elLeitor(), porque podem estar na janela do sistema');
      }
      console.log('  [PASS] Leitor: ✕ fecha, Minimizar encolhe, Stop só a transmitir; música nova com o leitor minimizado não o maximiza');
      assert.ok(leitor.includes('function videoSoNoSistema(') && leitor.includes('if (videoSoNoSistema(it)) return abrirNoSistema(it.path, { media: true });'), '.rmvb abre logo no programa do sistema');
      const wd = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
      assert.ok(/'\.rmvb', '\.rm'\]\.includes\(ext\)\) return 'video'/.test(wd), '.rmvb é vídeo (ícone e filtro)');
      console.log('  [PASS] .rmvb: categoria vídeo e abre no VLC / programa do sistema');
      const ms = fs.readFileSync(path.join(__dirname, '..', 'src', 'media-subs.js'), 'utf8');
      assert.ok(ms.includes("'celluloid', 'Celluloid'") && ms.includes("'mpv', 'mpv'"), 'Linux: Celluloid e mpv como programa do sistema');
      const { argumentosJanela: aj2 } = require('../src/janela');
      assert.ok(aj2('u', 'p', 'linux').some((a) => a.includes('AcceleratedVideoDecodeLinuxGL')), 'Linux: descodificação por hardware');
      assert.ok(!aj2('u', 'p', 'win32').some((a) => a.startsWith('--enable-features')), 'Windows: sem flags extra');
      console.log('  [PASS] Linux: VA-API no navegador do painel, Celluloid/mpv; medição de imagens perdidas');
    }

    console.log('✓ Todos os testes de legendas embutidas + editor de documentos + pausa/cancel passaram!');
  } finally {
    if (srv) await srv.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
