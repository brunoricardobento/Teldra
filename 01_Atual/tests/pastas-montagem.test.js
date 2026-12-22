'use strict';
// Linux: a pasta aberta no explorador (Thunar, Nemo) tem de continuar a receber os avisos do disco montado.
// O rclone deitava-a fora ao fim de 2 × --dir-cache-time; agora é o Teldra que a manda reler, sem a deitar fora.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { VigiaPastas, pastaListada, CABECALHO } = require('../src/pastas-montagem');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const pedido = (id, url) => ({ headers: { [CABECALHO]: id }, url });

(async () => {
  const pedidos = [];
  let falhar = false;
  const v = new VigiaPastas({
    rc: {}, prefixo: '/_dav/gdrive', validadeMs: 50,
    pedidoRc: async (rc, metodo, corpo) => { if (falhar) throw new Error('sem resposta'); pedidos.push([metodo, corpo]); },
  });

  // Uma pasta listada é dada como desatualizada depois da validade, e só uma vez por listagem.
  pastaListada(pedido(v.id, '/_dav/gdrive/O%20meu%20disco/%C3%81lbum/'));
  pastaListada(pedido(v.id, '/_dav/gdrive/O%20meu%20disco/%C3%81lbum/'));
  pastaListada(pedido(v.id, '/_dav/gdrive/'));
  assert.strictEqual(pedidos.length, 0, 'antes da validade a lista serve');
  await espera(500);
  assert.strictEqual(pedidos.length, 1);
  assert.strictEqual(pedidos[0][0], 'vfs/forget');
  assert.deepStrictEqual(Object.values(pedidos[0][1]).sort(), ['O meu disco/Álbum/_', '_']);
  // Sempre «file»: com «dir» o rclone deitava a pasta fora e o Thunar deixava de atualizar.
  assert.ok(Object.keys(pedidos[0][1]).every((k) => k.startsWith('file')));

  // Listagens de outros programas ou de outra montagem não contam.
  pastaListada({ headers: {}, url: '/_dav/gdrive/a/' });
  pastaListada(pedido('outra', '/_dav/gdrive/a/'));
  pastaListada(pedido(v.id, '/_dav/telegram/a/'));
  assert.strictEqual(v.pastas.size, 0);

  // Se o rclone não responder, a pasta fica marcada para nova tentativa.
  falhar = true;
  pastaListada(pedido(v.id, '/_dav/gdrive/a/'));
  await espera(400);
  assert.ok(v.pastas.has('a'));

  v.parar();
  pastaListada(pedido(v.id, '/_dav/gdrive/a/'));
  assert.strictEqual(v.pastas.size, 0);

  // A montagem usa mesmo este mecanismo no Linux.
  const fonte = fs.readFileSync(path.join(__dirname, '..', 'src', 'rclone-mount.js'), 'utf8');
  assert.ok(/'--dir-cache-time', vigia \? CACHE_LONGA/.test(fonte));

  console.log('pastas-montagem: ok');
})().catch((e) => { console.error(e); process.exit(1); });
