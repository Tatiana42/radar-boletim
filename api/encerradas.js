// Licitações já encerradas (publicadas no período), filtradas por palavras-chave,
// com a lista de atas publicadas no PNCP — para achar empresas inabilitadas.
// GET /api/encerradas?uf=RS&kw=tinta&dias=60&mod=6&de=1&ate=4
const BASE = 'https://pncp.gov.br/api/consulta/v1/contratacoes/publicacao';
const sem = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
const pausa = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url, tent = 0) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (r.status === 429 && tent < 3) { await pausa(4000 * (tent + 1)); return getJson(url, tent + 1); }
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw new Error('PNCP respondeu ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const uf = String(q.uf || 'RS').toUpperCase().slice(0, 2);
  const kws = String(q.kw || '').split(',').map(s => sem(s.trim())).filter(Boolean);
  const dias = Math.min(180, Math.max(7, parseInt(q.dias || '60', 10)));
  const mod = String(parseInt(q.mod || '6', 10));
  const de = Math.max(1, parseInt(q.de || '1', 10)), ate = Math.min(de + 5, Math.max(de, parseInt(q.ate || String(de + 3), 10)));
  const hoje = new Date(), ini = new Date(Date.now() - dias * 864e5);
  const t0 = Date.now(), achados = [];
  let pag = de, total = de, lidas = 0;
  try {
    while (pag <= Math.min(total, ate) && Date.now() - t0 < 45000) {
      const j = await getJson(BASE + '?' + new URLSearchParams({ dataInicial: ymd(ini), dataFinal: ymd(hoje), codigoModalidadeContratacao: mod, uf, pagina: pag, tamanhoPagina: 50 }));
      total = (j && j.totalPaginas) || 0;
      for (const c of (j && j.data) || []) {
        lidas++;
        const obj = c.objetoCompra || '';
        const hit = kws.filter(k => sem(obj).includes(k));
        if (!kws.length || !hit.length) continue;
        if (c.dataEncerramentoProposta && new Date(c.dataEncerramentoProposta) > hoje) continue; // ainda aberta
        const o = c.orgaoEntidade || {}, u = c.unidadeOrgao || {};
        let atas = [];
        try {
          await pausa(400);
          const arq = await getJson(`https://pncp.gov.br/api/pncp/v1/orgaos/${o.cnpj}/compras/${c.anoCompra}/${c.sequencialCompra}/arquivos`);
          atas = (arq || []).filter(a => /ata|julgamento|habilita|resultado/i.test((a.titulo || '') + ' ' + (a.tipoDocumentoNome || '')))
            .map(a => ({ titulo: a.titulo, tipo: a.tipoDocumentoNome, url: a.url }));
        } catch (e) { /* segue sem atas */ }
        achados.push({
          id: c.numeroControlePNCP, orgao: o.razaoSocial, cidade: u.municipioNome, uf: u.ufSigla, ibge: u.codigoIbge || '', esfera: o.esferaId || '',
          objeto: obj, valor: c.valorTotalEstimado || 0, homologado: c.valorTotalHomologado || 0,
          situacao: c.situacaoCompraNome, encerrou: c.dataEncerramentoProposta, palavras: hit, atas,
          link: `https://pncp.gov.br/app/editais/${o.cnpj}/${c.anoCompra}/${c.sequencialCompra}`,
          portal: c.linkSistemaOrigem || ''
        });
      }
      pag++;
      if (pag <= Math.min(total, ate)) await pausa(800);
    }
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=43200');
    res.status(200).json({ uf, lidas, ultimaPagina: pag - 1, totalPaginas: total, achados });
  } catch (e) {
    res.status(502).json({ erro: e.message, achados, lidas });
  }
};
