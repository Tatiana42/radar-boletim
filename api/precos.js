// Histórico de preços: procura no PNCP compras com a palavra, abre os itens
// e devolve os valores unitários homologados (quem venceu e por quanto).
// GET /api/precos?q=tinta acrilica 18 litros&uf=RS&pag=1
const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const pausa = ms => new Promise(r => setTimeout(r, ms));
const PN = 'https://pncp.gov.br/api/pncp/v1/orgaos/';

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

module.exports = async (req, res) => {
  const qq = req.query || {};
  const q = String(qq.q || '').trim().slice(0, 120);
  const uf = String(qq.uf || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
  const pag = Math.max(1, Math.min(10, parseInt(qq.pag || '1', 10)));
  if (!q) return res.status(400).json({ erro: 'Digite o produto ou serviço.' });
  const palavras = sem(q).split(/\s+/).filter(w => w.length > 2 || /\d/.test(w));
  const t0 = Date.now(), precos = [];
  try {
    const p = { q, tipos_documento: 'edital', ordenacao: '-data', pagina: pag, tam_pagina: 12, status: 'encerradas' };
    if (uf) p.ufs = uf;
    const busca = await getJson('https://pncp.gov.br/api/search/?' + new URLSearchParams(p));
    const compras = (busca && busca.items) || [];
    if (qq.debug) return res.status(200).json({ total: busca && busca.total, exemplo: compras[0] || null });
    let abertas = 0;
    for (const c of compras) {
      if (Date.now() - t0 > 45000) break;
      const cnpj = c.orgao_cnpj, ano = c.ano, seq = c.numero_sequencial;
      if (!cnpj || !ano || !seq) continue;
      abertas++;
      let itens = [];
      try { for (let ip = 1; ip <= 5; ip++) { const pg = (await getJson(`${PN}${cnpj}/compras/${ano}/${seq}/itens?pagina=${ip}&tamanhoPagina=100`)) || []; itens.push(...pg); if (pg.length < 100 || Date.now() - t0 > 40000) break; } } catch (e) { if (!itens.length) continue; }
      const bons = itens.filter(i => {
        const d = sem(i.descricao);
        return palavras.every(w => d.includes(w)) && i.temResultado !== false;
      }).slice(0, 4);
      for (const i of bons) {
        await pausa(250);
        let rs = [];
        try { rs = (await getJson(`${PN}${cnpj}/compras/${ano}/${seq}/itens/${i.numeroItem}/resultados`)) || []; } catch (e) { rs = []; }
        for (const r of rs) {
          const unit = r.valorUnitarioHomologado || 0;
          if (!unit) continue;
          precos.push({
            item: i.descricao, unidade: i.unidadeMedida || '', qtd: r.quantidadeHomologada || i.quantidade || 0,
            estimado: i.valorUnitarioEstimado || 0, homologado: unit,
            fornecedor: r.nomeRazaoSocialFornecedor || '', cnpjFornecedor: r.niFornecedor || '', porte: r.porteFornecedorNome || '',
            data: r.dataResultado || c.data_publicacao_pncp || '',
            orgao: c.orgao_nome || '', cidade: c.municipio_nome || '', uf: c.uf || '', ibge: c.codigo_ibge || '', esfera: c.esfera_id || '',
            link: `https://pncp.gov.br/app/editais/${cnpj}/${ano}/${seq}`
          });
        }
      }
      await pausa(300);
    }
    res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=172800');
    res.status(200).json({ q, uf, pag, total: (busca && busca.total) || 0, compras: abertas, precos });
  } catch (e) {
    res.status(502).json({ erro: e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : ''), precos });
  }
};
