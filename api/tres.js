// Estratégia 3x1: os 4 últimos processos de um órgão para um produto/segmento.
// Lista:   GET /api/tres?q=tinta&orgao=caxias do sul&uf=RS
// Detalhe: GET /api/tres?det=CNPJ/ANO/SEQ&q=tinta
const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pausa = ms => new Promise(r => setTimeout(r, ms));
const PN = 'https://pncp.gov.br/api/pncp/v1/orgaos/';
const PARA = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'para', 'com']);

async function getJson(url, tent = 0) {
  let r;
  try { r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; RadarBoletim/1.0)' } }); }
  catch (e) { if (tent < 2) { await pausa(1500); return getJson(url, tent + 1); } throw e; }
  if (r.status === 429 && tent < 3) { await pausa(3000 * (tent + 1)); return getJson(url, tent + 1); }
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw new Error('PNCP respondeu ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const palavras = s => sem(s).split(/\s+/).filter(w => w.length > 2 && !PARA.has(w));

async function lista(q, orgao, uf, res) {
  const pq = palavras(q), po = palavras(orgao), cnpj = String(orgao).replace(/\D/g, '');
  const grupos = new Map(); let lidas = 0;
  for (let pag = 1; pag <= 12; pag++) {
    const p = { q: (q + ' ' + (cnpj.length === 14 ? '' : orgao)).trim(), tipos_documento: 'edital', ordenacao: '-data', pagina: pag, tam_pagina: 20, status: 'encerradas' };
    if (uf) p.ufs = uf;
    const j = await getJson('https://pncp.gov.br/api/search/?' + new URLSearchParams(p));
    const its = (j && j.items) || [];
    for (const i of its) {
      lidas++;
      const nome = sem(i.orgao_nome + ' ' + (i.municipio_nome || ''));
      const okOrg = cnpj.length === 14 ? i.orgao_cnpj === cnpj : po.every(w => nome.includes(w));
      const okObj = pq.some(w => sem(i.description).includes(w));
      if (!okOrg || !okObj) continue;
      const g = grupos.get(i.orgao_cnpj) || { cnpj: i.orgao_cnpj, orgao: i.orgao_nome, cidade: i.municipio_nome, uf: i.uf, ibge: i.codigo_ibge || '', esfera: i.esfera_id || '', processos: [] };
      if (g.processos.length < 4) g.processos.push({
        ano: i.ano, seq: i.numero_sequencial, numero: i.numero, titulo: i.title, objeto: i.description,
        modalidade: i.modalidade_licitacao_nome, data: i.data_publicacao_pncp, valor: i.valor_global || 0,
        link: `https://pncp.gov.br/app/editais/${i.orgao_cnpj}/${i.ano}/${i.numero_sequencial}`
      });
      grupos.set(i.orgao_cnpj, g);
    }
    const cheio = [...grupos.values()].some(g => g.processos.length >= 4);
    if (its.length < 20 || cheio) break;
    await pausa(250);
  }
  const orgaos = [...grupos.values()].sort((a, b) => b.processos.length - a.processos.length).slice(0, 5);
  res.setHeader('Cache-Control', 's-maxage=43200, stale-while-revalidate=86400');
  res.status(200).json({ q, orgao, uf, lidas, orgaos });
}

async function detalhe(det, q, res) {
  const [cnpj, ano, seq] = String(det).split('/').map(s => s.replace(/\D/g, ''));
  if (!cnpj || !ano || !seq) return res.status(400).json({ erro: 'processo inválido' });
  const base = `${PN}${cnpj}/compras/${ano}/${seq}`, pq = palavras(q), t0 = Date.now();
  const [compra, arqs, itens] = await Promise.all([
    getJson(base).catch(() => null), getJson(base + '/arquivos').catch(() => []), (async () => { const all = []; for (let ip = 1; ip <= 5; ip++) { const pg = (await getJson(base + `/itens?pagina=${ip}&tamanhoPagina=100`).catch(() => null)) || []; all.push(...pg); if (pg.length < 100) break; } return all; })()
  ]);
  const docs = (arqs || []).filter(a => /^https:\/\//.test(a.url || '')).map(a => ({ titulo: a.titulo || a.tipoDocumentoNome, tipo: a.tipoDocumentoNome || '', url: a.url }));
  let lista = (itens || []).filter(i => i.temResultado !== false);
  const doProduto = lista.filter(i => pq.some(w => sem(i.descricao).includes(w)));
  if (doProduto.length) lista = doProduto;
  const out = [];
  for (const i of lista.slice(0, 8)) {
    if (Date.now() - t0 > 40000) break;
    let rs = [];
    try { rs = (await getJson(`${base}/itens/${i.numeroItem}/resultados`)) || []; } catch (e) { rs = []; }
    const r = rs.find(x => x.valorUnitarioHomologado) || null;
    const est = i.valorUnitarioEstimado || 0, hom = r ? r.valorUnitarioHomologado : 0;
    out.push({
      n: i.numeroItem, item: i.descricao, unidade: i.unidadeMedida || '', qtd: i.quantidade || 0, estimado: est, homologado: hom,
      desconto: est && hom ? Math.round((1 - hom / est) * 1000) / 10 : null,
      vencedor: r ? r.nomeRazaoSocialFornecedor : '', porte: r ? r.porteFornecedorNome : '', cnpjVencedor: r ? r.niFornecedor : ''
    });
    await pausa(200);
  }
  const comp = out.filter(x => x.estimado && x.homologado);
  const somaE = comp.reduce((t, x) => t + x.estimado * (x.qtd || 1), 0), somaH = comp.reduce((t, x) => t + x.homologado * (x.qtd || 1), 0);
  const c = compra || {};
  res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=172800');
  res.status(200).json({
    det, situacao: c.situacaoCompraNome || '', criterio: (c.criterioJulgamentoNome || ''), srp: !!c.srp,
    estimadoTotal: c.valorTotalEstimado || 0, homologadoTotal: c.valorTotalHomologado || 0,
    portal: c.linkSistemaOrigem || '', abertura: c.dataAberturaProposta || '', encerramento: c.dataEncerramentoProposta || '',
    descontoMedio: somaE ? Math.round((1 - somaH / somaE) * 1000) / 10 : null,
    itensAnalisados: out.length, itensTotal: (itens || []).length, itens: out, docs
  });
}

module.exports = async (req, res) => {
  const qq = req.query || {};
  const q = String(qq.q || '').trim().slice(0, 100);
  try {
    if (qq.det) return await detalhe(qq.det, q, res);
    const orgao = String(qq.orgao || '').trim().slice(0, 100);
    const uf = String(qq.uf || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
    if (!q || !orgao) return res.status(400).json({ erro: 'Digite o produto e o órgão (nome da cidade ou CNPJ).' });
    return await lista(q, orgao, uf, res);
  } catch (e) {
    res.status(502).json({ erro: e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : '') });
  }
};
