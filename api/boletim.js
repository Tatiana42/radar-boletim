// Robô de busca: licitações abertas para proposta no PNCP, filtradas por palavras-chave.
// GET /api/boletim?uf=RS&kw=tinta,material de construção&dias=30&de=1&ate=4
// O PNCP entrega no máximo 50 por página; a página do boletim chama em blocos de páginas.
const BASE = 'https://pncp.gov.br/api/consulta/v1/contratacoes/proposta';
const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
const pausa = ms => new Promise(r => setTimeout(r, ms));

async function pagina(params, tent = 0) {
  const r = await fetch(BASE + '?' + new URLSearchParams(params), { headers: { accept: 'application/json' } });
  if (r.status === 429 && tent < 3) { await pausa(4000 * (tent + 1)); return pagina(params, tent + 1); }
  if (r.status === 204) return { data: [], totalPaginas: 0 };
  if (!r.ok) throw new Error('PNCP respondeu ' + r.status);
  return r.json();
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const uf = String(q.uf || 'RS').toUpperCase().slice(0, 2);
  const kws = String(q.kw || '').split(',').map(s => sem(s.trim())).filter(Boolean);
  const dias = Math.min(90, Math.max(1, parseInt(q.dias || '30', 10)));
  const fim = new Date(Date.now() + dias * 864e5);
  const inicio = Date.now(), achados = [];
  const de = Math.max(1, parseInt(q.de || '1', 10)), ate = Math.min(de + 5, Math.max(de, parseInt(q.ate || String(de + 3), 10)));
  let pag = de, total = de, lidas = 0;
  try {
    while (pag <= Math.min(total, ate) && Date.now() - inicio < 50000) {
      const pp = { dataFinal: ymd(fim), uf, pagina: pag, tamanhoPagina: 50 };
      if (/^\d+$/.test(String(q.mod || ''))) pp.codigoModalidadeContratacao = String(q.mod);
      const j = await pagina(pp);
      total = j.totalPaginas || 0;
      for (const c of j.data || []) {
        lidas++;
        const obj = c.objetoCompra || '';
        const hit = kws.length ? kws.filter(k => sem(obj).includes(k)) : ['(sem filtro)'];
        if (!hit.length) continue;
        const o = c.orgaoEntidade || {}, u = c.unidadeOrgao || {};
        achados.push({
          id: c.numeroControlePNCP,
          orgao: o.razaoSocial, cidade: u.municipioNome, uf: u.ufSigla, ibge: u.codigoIbge || '', esfera: o.esferaId || '',
          objeto: obj, valor: c.valorTotalEstimado || 0,
          modalidade: c.modalidadeNome, encerra: c.dataEncerramentoProposta,
          palavras: hit,
          link: o.cnpj && c.anoCompra && c.sequencialCompra ? `https://pncp.gov.br/app/editais/${o.cnpj}/${c.anoCompra}/${c.sequencialCompra}` : (c.linkSistemaOrigem || ''),
          portal: c.linkSistemaOrigem || ''
        });
      }
      pag++;
      if (pag <= Math.min(total, ate)) await pausa(800);
    }
    achados.sort((a, b) => String(a.encerra).localeCompare(String(b.encerra)));
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=43200');
    res.status(200).json({ uf, palavras: kws, lidas, ultimaPagina: pag - 1, totalPaginas: total, achados });
  } catch (e) {
    res.status(502).json({ erro: e.message, achados, lidas });
  }
};
