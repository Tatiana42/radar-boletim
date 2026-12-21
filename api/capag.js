// CAPAG (Capacidade de Pagamento) dos municípios, do Tesouro Nacional.
// Baixa a planilha mais recente do Tesouro Transparente, lê a aba "Prévia da CAPAG"
// e devolve { ibge: nota }. GET /api/capag?uf=RS  (ou sem uf para o Brasil todo)
const zlib = require('zlib');
const CKAN = 'https://www.tesourotransparente.gov.br/ckan/api/3/action/package_show?id=capag-municipios';
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; RadarBoletim/1.0)' };
let memo = null; // fica na memória da função enquanto ela estiver quente

function zipEntries(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('planilha inválida');
  const n = buf.readUInt16LE(e + 10), off = buf.readUInt32LE(e + 16), out = {};
  let p = off;
  for (let i = 0; i < n; i++) {
    const met = buf.readUInt16LE(p + 10), csz = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28),
      xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    out[buf.toString('utf8', p + 46, p + 46 + nl)] = { met, csz, lo };
    p += 46 + nl + xl + cl;
  }
  return name => {
    const f = out[name]; if (!f) return null;
    const ln = buf.readUInt16LE(f.lo + 26), lx = buf.readUInt16LE(f.lo + 28), d = buf.subarray(f.lo + 30 + ln + lx, f.lo + 30 + ln + lx + f.csz);
    return (f.met === 8 ? zlib.inflateRawSync(d) : d).toString('utf8');
  };
}
const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

async function carregar() {
  if (memo && Date.now() - memo.t < 6 * 3600e3) return memo;
  const pk = await (await fetch(CKAN, { headers: UA })).json();
  const rs = ((pk.result && pk.result.resources) || []).filter(r => /xlsx/i.test(r.format || r.url) && /capag/i.test(r.url));
  const quando = r => String(r.last_modified || r.created || '');
  rs.sort((a, b) => quando(b).localeCompare(quando(a)));
  const r = rs[0]; if (!r) throw new Error('planilha da CAPAG não encontrada');
  const buf = Buffer.from(await (await fetch(r.url, { headers: UA })).arrayBuffer());
  const get = zipEntries(buf);
  const wb = get('xl/workbook.xml') || '', rels = get('xl/_rels/workbook.xml.rels') || '';
  const sh = [...wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)];
  const alvo = sh.find(s => /pr[eé]via/i.test(dec(s[1]))) || sh[0];
  const rel = new RegExp('Id="' + alvo[2] + '"[^>]*Target="([^"]+)"').exec(rels) || new RegExp('Target="([^"]+)"[^>]*Id="' + alvo[2] + '"').exec(rels);
  const path = 'xl/' + rel[1].replace(/^\/?xl\//, '');
  const ss = [...(get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => dec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const xml = get(path) || '';
  const notas = {}, nomes = {};
  for (const row of xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
    const cel = {};
    for (const c of row[1].matchAll(/<c r="([A-D])\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] || ''), is = /<t[^>]*>([\s\S]*?)<\/t>/.exec(c[3] || '');
      cel[c[1]] = /t="s"/.test(c[2]) && v ? ss[+v[1]] : v ? dec(v[1]) : is ? dec(is[1]) : '';
    }
    const ib = String(cel.A || '').trim();
    if (!/^\d{7}$/.test(ib)) continue;
    notas[ib] = { n: String(cel.D || '').trim() || 'n.d.', uf: String(cel.C || '').trim(), m: String(cel.B || '').trim() };
  }
  memo = { t: Date.now(), fonte: r.name || '', arquivo: r.url, data: r.created || '', notas };
  return memo;
}

module.exports = async (req, res) => {
  const uf = String((req.query || {}).uf || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
  try {
    const m = await carregar();
    const out = {};
    for (const [ib, v] of Object.entries(m.notas)) if (!uf || v.uf === uf) out[ib] = [v.n, v.m, v.uf];
    res.setHeader('Cache-Control', 's-maxage=604800, stale-while-revalidate=1209600');
    res.status(200).json({ fonte: m.fonte, data: m.data, arquivo: m.arquivo, uf, total: Object.keys(out).length, capag: out });
  } catch (e) {
    res.status(502).json({ erro: e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message || '') + ')' : '') });
  }
};
