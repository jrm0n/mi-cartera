import {createHash} from "node:crypto";
// HISTORICO-16: cierre diario oficial de Tradegate y servicio público MDS de Xetra.
// HISTORICO-11: cotizaciones recientes y recuperación anterior independiente de las compras.
// Sustituir el código completo de resolve-fund en Supabase.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function envJsonKey(name: string, key = "default") {
  const raw = Deno.env.get(name);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.[key] ?? null;
  } catch {
    return null;
  }
}

function normalizeIsin(value: unknown) {
  return String(value ?? "").trim().toUpperCase();
}

function validIsin(isin: string) {
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return false;
  const expanded = [...isin]
    .map((c) => /[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)
    .join("");
  let sum = 0;
  let doubleDigit = false;
  for (let i = expanded.length - 1; i >= 0; i--) {
    let n = Number(expanded[i]);
    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function decodeHtml(text: string) {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&aacute;/gi, "á")
    .replace(/&eacute;/gi, "é")
    .replace(/&iacute;/gi, "í")
    .replace(/&oacute;/gi, "ó")
    .replace(/&uacute;/gi, "ú")
    .replace(/&ntilde;/gi, "ñ")
    .replace(/&Aacute;/g, "Á")
    .replace(/&Eacute;/g, "É")
    .replace(/&Iacute;/g, "Í")
    .replace(/&Oacute;/g, "Ó")
    .replace(/&Uacute;/g, "Ú")
    .replace(/&Ntilde;/g, "Ñ")
    .replace(/&euro;|&#8364;/gi, "€")
    .replace(/\s+/g, " ")
    .trim();
}

function between(text: string, start: RegExp, end: RegExp) {
  const a = text.match(start);
  if (!a || a.index == null) return null;
  const from = a.index + a[0].length;
  const tail = text.slice(from);
  const b = tail.match(end);
  const value = (b && b.index != null ? tail.slice(0, b.index) : tail).trim();
  return value || null;
}

function cleanField(value: string | null, max = 240) {
  if (!value) return null;
  const v = value.replace(/\s+/g, " ").trim();
  if (!v || /^n\/?a$/i.test(v) || /^-+$/.test(v)) return null;
  return v.slice(0, max);
}

function parseEuropeanNumber(value: string | null) {
  if (!value) return null;
  const compact = value.replace(/\s/g, "");
  const normalized = compact.includes(",")
    ? compact.replace(/\./g, "").replace(",", ".")
    : compact;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function finectSlug(name: string) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// Identidades contrastadas con las gestoras; solo reparan nombres ausentes o genéricos.
const verifiedFundNames:Record<string,string>={
  IE00BMC38736:"VanEck Semiconductor UCITS ETF",
  LU2466448532:"Echiquier Space B",
};
function validFundName(value:unknown):string|null {
  const name=cleanField(value==null?null:String(value),200);
  if(!name)return null;
  const normalized=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
  if(/^(?:ficha (?:de |del )?fondo|caracteristicas|quefondos|vdos)(?:\s*[:|·-].*|\s*)$/.test(normalized))return null;
  return name;
}
function chooseFundName(isin:string,...candidates:unknown[]):string {
  for(const candidate of candidates){const name=validFundName(candidate);if(name&&name!==isin)return name;}
  return verifiedFundNames[isin]||isin;
}

async function fetchVdos(isin: string) {
  // The mobile fiche exposes metadata and the latest published NAV as plain text.
  const sourceUrl = `https://www.quefondos.com/m/es/fondos/ficha/?isin=${encodeURIComponent(isin)}`;
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MiCartera/0.10.0; personal portfolio resolver)",
        "Accept": "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { sourceUrl, ok: false, status: response.status, name: null, category: null, manager: null, benchmark: null, nav: null, navDate: null, navCurrency: null };
    const html = await response.text();
    const text = decodeHtml(html);
    const verifiedIsin=text.match(/\bISIN\s*:\s*([A-Z]{2}[A-Z0-9]{10})\b/i)?.[1];
    const headings=[...html.matchAll(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/gi)].map(m=>m[1]);
    const title=html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    const name=[...headings,title].map(raw=>validFundName(decodeHtml(raw||"").replace(/\s*[-|·]\s*(?:Quefondos|VDOS).*$/i,"").trim())).find(Boolean)||null;
    const category = cleanField(between(text, /Categoría VDOS\s*:?\s*/i, /Rating VDOS\s*:?/i));
    const manager = cleanField(between(text, /Gestora\s*:?\s*/i, /Categoría VDOS\s*:?/i));
    const benchmark = cleanField(between(text, /Referencia\s*:?\s*/i, /Última valoración|Valor liquidativo|Rentabilidades|Política de inversión/i));
    const valuation = between(text, /Última valoración\s*/i, /Evolución histórica|Rentabilidades acumuladas|Rentabilidades anuales/i) ?? text;
    const navMatch = valuation.match(/Valor liquidativo\s*:?\s*([0-9][0-9.\s]*(?:,[0-9]+)?|[0-9]+(?:\.[0-9]+)?)\s*([A-Z]{3})/i);
    const dateMatch = valuation.match(/\bFecha\s*:?\s*(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2})\b/i);
    const nav = parseEuropeanNumber(navMatch?.[1] ?? null);
    const navCurrency = navMatch?.[2]?.toUpperCase() ?? null;
    const navDate = dateMatch
      ? `${dateMatch[3]}-${String(dateMatch[2]).padStart(2,"0")}-${String(dateMatch[1]).padStart(2,"0")}`
      : null;
    const founded=text.match(/Fecha de constitución\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
    const inception=founded?founded[3]+'-'+founded[2]+'-'+founded[1]:null;
    return { verifiedIsin,inception,sourceUrl:response.url || sourceUrl, ok: !!(name || category || manager || benchmark || (nav && navDate)), status: response.status, name, category, manager, benchmark, nav, navDate, navCurrency };
  } catch (error) {
    return { sourceUrl, ok: false, error: String(error), name: null, category: null, manager: null, benchmark: null, nav: null, navDate: null, navCurrency: null };
  }
}

async function fetchFinect(isin: string, name: string) {
  const slug = finectSlug(name);
  const sourceUrl = `https://www.finect.com/fondos-inversion/${encodeURIComponent(isin)}-${slug}`;
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MiCartera/0.4.4; personal portfolio resolver)",
        "Accept": "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { sourceUrl, ok: false, status: response.status, category: null, manager: null, benchmark: null };
    const text = decodeHtml(await response.text());
    // Restrict parsing to the information block so menu/footer repetitions do not pollute fields.
    const marker = text.search(/\bInformación\b/i);
    const info = marker >= 0 ? text.slice(marker) : text;
    const manager = cleanField(between(info, /\bGestora\s*/i, /\bCategoría\s*/i));
    const category = cleanField(between(info, /\bCategoría\s*/i, /\bBenchmark\s*/i));
    const benchmark = cleanField(between(info, /\bBenchmark\s*/i, /\bFondo indexado\b/i));
    const validPage = info.includes(isin) || text.includes(isin);
    return {
      sourceUrl: response.url || sourceUrl,
      ok: validPage && !!(category || manager || benchmark),
      status: response.status,
      category: validPage ? category : null,
      manager: validPage ? manager : null,
      benchmark: validPage ? benchmark : null,
    };
  } catch (error) {
    return { sourceUrl, ok: false, error: String(error), category: null, manager: null, benchmark: null };
  }
}


function exchangeDisplayName(code: string) {
  const key = String(code || "").toUpperCase();
  const names: Record<string, string> = {
    TDG: "Tradegate", TGAT: "Tradegate", TGATE: "Tradegate", TRADEGATE: "Tradegate",
    XETRA: "Xetra", F: "Frankfurt", FRA: "Frankfurt", LSE: "London Stock Exchange",
    SW: "SIX Swiss Exchange", SIX: "SIX Swiss Exchange", PA: "Euronext Paris",
    AS: "Euronext Amsterdam", MI: "Borsa Italiana", EUFUND: "Fondo europeo (EUFUND)",
  };
  return names[key] || key || "Mercado sin identificar";
}

function isTradegateListing(listing: any) {
  const code = String(listing?.exchange_code || "").toUpperCase();
  const name = String(listing?.exchange_name || "").toLowerCase();
  const sym = String(listing?.provider_symbol || "");
  return sym.startsWith("TRADEGATE:") || ["TDG","TGAT","TGATE","TRADEGATE"].includes(code) || name.includes("tradegate");
}

function parseDecimal(value: string | null) {
  if (!value) return null;
  const n = Number(value.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

type OfficialSeriesRow = { date: string; price: number };
type OfficialSeriesResult = {
  ok: boolean;
  source: string | null;
  sourceUrl: string | null;
  currency: string | null;
  rows: OfficialSeriesRow[];
  reason?: string;
  status?: number;
  error?: string;
};

/*
 * Official NAV adapters.
 *
 * This is deliberately based on the manager/name, not on one particular ISIN.
 * Adding support for another management company only requires a new adapter;
 * the freshness comparison and database writes below remain unchanged.
 */
async function fetchOfficialCsvSeries(isin: string): Promise<OfficialSeriesResult> {
  const source = "La Financière de l'Echiquier · histórico oficial";
  const sourceUrl = `https://cdn.lfde.com/xml/${encodeURIComponent(isin)}.csv`;
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MiCartera/0.10.0; personal portfolio resolver)",
        "Accept": "text/csv,text/plain,application/octet-stream,*/*",
        "Cache-Control": "no-cache",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { ok:false, source, sourceUrl, currency:"EUR", rows:[], status:response.status, reason:"OFFICIAL_SOURCE_HTTP_ERROR" };

    const lines = (await response.text())
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (normalizeIsin(lines[0]) !== isin) {
      return { ok:false, source, sourceUrl, currency:"EUR", rows:[], reason:"OFFICIAL_SOURCE_ISIN_MISMATCH" };
    }

    const headerIndex = lines.findIndex((line) => /^Date;Fonds(?:;|$)/i.test(line));
    if (headerIndex < 0) return { ok:false, source, sourceUrl, currency:"EUR", rows:[], reason:"OFFICIAL_SOURCE_INVALID_FORMAT" };

    const byDate = new Map<string, OfficialSeriesRow>();
    for (const line of lines.slice(headerIndex + 1)) {
      const cells = line.split(";");
      const date = String(cells[0] ?? "").trim();
      const price = parseDecimal(String(cells[1] ?? "").trim());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !price) continue;
      byDate.set(date, { date, price });
    }
    const rows = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
    if (!rows.length) return { ok:false, source, sourceUrl, currency:"EUR", rows:[], reason:"OFFICIAL_SOURCE_EMPTY" };
    return { ok:true, source, sourceUrl:response.url || sourceUrl, currency:"EUR", rows };
  } catch (error) {
    return { ok:false, source, sourceUrl, currency:"EUR", rows:[], reason:"OFFICIAL_SOURCE_UNAVAILABLE", error:String(error) };
  }
}

async function fetchOfficialFundSeries(isin: string): Promise<OfficialSeriesResult> {
  // El adaptador se intenta para cualquier ISIN y valida que el propio archivo
  // declare exactamente ese ISIN. No hay listas de fondos ni reglas por nombre.
  return await fetchOfficialCsvSeries(isin);
}

function calendarAgeDays(date: string | null | undefined) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const quote = new Date(`${date}T00:00:00Z`).getTime();
  const today = new Date();
  const utcToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.max(0, Math.floor((utcToday - quote) / 86400000));
}

function validCurrency(value: unknown) {
  return /^[A-Z]{3}$/.test(String(value ?? "").toUpperCase());
}

function validQuoteDate(value: unknown) {
  const date=String(value??"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const time=new Date(`${date}T00:00:00Z`).getTime();
  if(!Number.isFinite(time))return false;
  const tomorrow=new Date();tomorrow.setUTCDate(tomorrow.getUTCDate()+1);tomorrow.setUTCHours(23,59,59,999);
  return time<=tomorrow.getTime();
}

function needsMetadataSearch(existing:any,listings:any[],force:boolean) {
  if(force||!existing||!validFundName(existing.name)||existing.name===existing.isin)return true;
  if(listings.length)return false;
  const type=String(existing.instrument_type||"").toUpperCase();
  if(/ETF|STOCK|EQUITY|SHARE/.test(type)||/\b(?:ETF|ETC|ETN)\b/i.test(existing.name))return true;
  // Los fondos con identidad conocida pueden carecer de símbolo bursátil.
  const knownFund=/FUND|MUTUAL/.test(type)||/VDOS|QUEFONDOS|ECHIQUIER|OFICIAL/i.test(String(existing.metadata_source||existing.data_provider||""));
  return !knownFund;
}

async function fetchTradegate(isin: string) {
  const sourceUrl = `https://www.tradegatebsx.com/orderbuch.php?isin=${encodeURIComponent(isin)}&lang=en`;
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MiCartera/0.4.4; personal portfolio resolver)",
        "Accept": "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { ok: false, sourceUrl, status: response.status };
    const text = decodeHtml(await response.text());
    if (!text.includes(isin)) return { ok: false, sourceUrl, status: response.status };
    const escapedIsin = isin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const info = text.match(new RegExp(
      `WKN\\s+Code\\s+ISIN\\s+Trading Currency\\s+\\S+\\s+([A-Z0-9.\\-]+)\\s+${escapedIsin}\\s+([A-Z]{3})`, "i"
    ));
    const ticker = info?.[1]?.trim() ?? null;
    const currency = info?.[2]?.trim().toUpperCase() ?? null;
    const lastMatch = text.match(/\bLast\s+([0-9]+(?:[.,][0-9]+)?)(?=\s+(?:Change|Turnover|Volume|Ø-price))/i);
    const last = parseDecimal(lastMatch?.[1] ?? null);
    const dateMatch = text.match(/Last Update:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
    const priceDate = dateMatch ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}` : null;
    if (!ticker || !currency) return { ok: false, sourceUrl, status: response.status };
    const instrumentType = /\bETF\s*\(/i.test(text) || /\bETF\b/i.test(text) ? "ETF" : null;
    return {
      ok: true, sourceUrl: response.url || sourceUrl, ticker, currency, last, priceDate, instrumentType,
      providerSymbol: `TRADEGATE:${isin}`, exchangeCode: "TGAT", exchangeName: "Tradegate",
    };
  } catch (error) {
    return { ok: false, sourceUrl, error: String(error) };
  }
}


function parseShortEuropeanDate(value: string) {
  const m = String(value || "").match(/\b(\d{1,2})\.\s*(Jan|Feb|Mär|Mar|Apr|Mai|May|Jun|Jul|Aug|Sep|Okt|Oct|Nov|Dez|Dec)\b/i);
  if (!m) return null;
  const months: Record<string, number> = {
    jan: 1, feb: 2, mär: 3, mar: 3, apr: 4, mai: 5, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dez: 12, dec: 12,
  };
  const month = months[m[2].toLowerCase()];
  if (!month) return null;
  const day = Number(m[1]);
  const now = new Date();
  let year = now.getUTCFullYear();
  let candidate = new Date(Date.UTC(year, month - 1, day));
  // Around New Year, a December quote belongs to the previous year.
  if (candidate.getTime() > now.getTime() + 3 * 86400000) {
    year -= 1;
    candidate = new Date(Date.UTC(year, month - 1, day));
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function htmlTableCells(rowHtml: string) {
  const cells: string[] = [];
  for (const m of rowHtml.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)) {
    cells.push(decodeHtml(m[1]));
  }
  return cells;
}

async function fetchBoersennewsTradegateReference(isin: string) {
  const sourceUrl = `https://www.boersennews.de/markt/fonds/detail/${encodeURIComponent(isin.toLowerCase())}/`;
  try {
    const response = await fetch(sourceUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MiCartera/0.4.6; personal portfolio resolver)",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "de-DE,de;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { ok: false, sourceUrl, status: response.status, close: null, priceDate: null, source: null };
    const html = await response.text();
    if (!html.toUpperCase().includes(isin.toUpperCase())) return { ok: false, sourceUrl, status: response.status, close: null, priceDate: null, source: null };

    // Prefer the exchange table row. It is keyed by the venue name and the last cell is the quoted course.
    for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (!/Tradegate/i.test(row[1])) continue;
      const cells = htmlTableCells(row[1]);
      if (!cells.length || !cells.some((c) => /^Tradegate$/i.test(c.trim()))) continue;
      const priceCell = [...cells].reverse().find((c) => /(?:EUR|€)/i.test(c) && /\d/.test(c));
      const priceMatch = priceCell?.match(/([0-9]{1,4}(?:[.,][0-9]{1,4}))\s*(?:EUR|€)/i);
      const close = parseDecimal(priceMatch?.[1] ?? null);
      const dateCell = cells.find((c) => /\b\d{1,2}\.\s*(?:Jan|Feb|Mär|Mar|Apr|Mai|May|Jun|Jul|Aug|Sep|Okt|Oct|Nov|Dez|Dec)\b/i.test(c));
      const priceDate = dateCell ? parseShortEuropeanDate(dateCell) : null;
      if (close && priceDate) {
        return { ok: true, sourceUrl: response.url || sourceUrl, close, priceDate, source: "boersennews.de · Tradegate reference close" };
      }
    }

    // Fallback for pages where the table is flattened or partly rendered by the server.
    const text = decodeHtml(html);
    const idx = text.search(/\bTradegate\b/i);
    if (idx >= 0) {
      const segment = text.slice(idx, idx + 700);
      const dateMatch = segment.match(/\b\d{1,2}\.\s*(?:Jan|Feb|Mär|Mar|Apr|Mai|May|Jun|Jul|Aug|Sep|Okt|Oct|Nov|Dez|Dec)\b/i);
      const priceMatches = [...segment.matchAll(/([0-9]{1,4}(?:[.,][0-9]{1,4}))\s*(?:EUR|€)/gi)];
      const close = priceMatches.length ? parseDecimal(priceMatches[priceMatches.length - 1][1]) : null;
      const priceDate = dateMatch ? parseShortEuropeanDate(dateMatch[0]) : null;
      if (close && priceDate) {
        return { ok: true, sourceUrl: response.url || sourceUrl, close, priceDate, source: "boersennews.de · Tradegate reference close" };
      }
    }
    return { ok: false, sourceUrl: response.url || sourceUrl, close: null, priceDate: null, source: null };
  } catch (error) {
    return { ok: false, sourceUrl, error: String(error), close: null, priceDate: null, source: null };
  }
}


function marketScreenerAbsoluteUrl(base: string, href: string) {
  try { return new URL(href, base).toString(); } catch { return null; }
}

function parseMarketScreenerDate(segment: string) {
  const iso = segment.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const eu = segment.match(/\b(\d{2})[.\/-](\d{2})[.\/-](20\d{2})\b/);
  if (eu) return `${eu[3]}-${eu[2]}-${eu[1]}`;
  return null;
}

function isMarketScreenerInstrumentUrl(value: string) {
  try {
    const u = new URL(value);
    if (!/(^|\.)marketscreener\.com$/i.test(u.hostname)) return false;
    return /\/(?:quote|cotizacion|kurs|quotazioni|koers)\/(?:etf|stock)\//i.test(u.pathname);
  } catch { return false; }
}

function normalizeSearchHref(base: string, rawHref: string) {
  const href = rawHref.replace(/&amp;/gi, '&').trim();
  try {
    const u = new URL(href, base);
    const uddg = u.searchParams.get('uddg');
    if (uddg) {
      const decoded = decodeURIComponent(uddg);
      if (isMarketScreenerInstrumentUrl(decoded)) return decoded.split('#')[0];
    }
    if (isMarketScreenerInstrumentUrl(u.toString())) return u.toString().split('#')[0];
  } catch { /* ignore */ }
  return null;
}

async function parseMarketScreenerTradegatePage(sourceUrl: string, isin: string, headers: Record<string,string>) {
  try {
    const r = await fetch(sourceUrl, { headers, redirect: 'follow', signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const html = await r.text();
    const text = decodeHtml(html);
    if (!text.includes(isin) || !/Tradegate/i.test(text)) return null;

    // The instrument page must itself correspond to the Tradegate listing.
    const marketMarker = text.search(/(?:Market Closed|Mercado cerrado|B[öo]rse geschlossen|Mercato chiuso|March[ée] ferm[ée]|Beurs gesloten)\s*-\s*Tradegate/i);
    if (marketMarker < 0) return null;

    const segment = text.slice(marketMarker, marketMarker + 2200);
    const priceDate = parseMarketScreenerDate(segment);
    let close: number | null = null;

    // Main header price immediately after the closed-market marker.
    const headerPrice = segment.match(/([0-9]{1,4}(?:[.,][0-9]{1,4}))\s*(?:EUR|€)/i);
    close = parseDecimal(headerPrice?.[1] ?? null);

    // Fallback: first quote row for the latest date on the Tradegate page.
    if (!close) {
      const quoteRow = text.match(/(?:Quotes|Cotizaciones|Kurse|Quotazioni)[\s\S]{0,1800}?(20\d{2}-\d{2}-\d{2}|\d{2}[.\/-]\d{2}[.\/-]20\d{2})\s+(?:€\s*)?([0-9]{1,4}(?:[.,][0-9]{1,4}))/i);
      close = parseDecimal(quoteRow?.[2] ?? null);
    }

    if (!close || !priceDate) return null;
    return { ok: true, sourceUrl: r.url || sourceUrl, close, priceDate, source: 'MarketScreener · Tradegate close' };
  } catch { return null; }
}

async function discoverMarketScreenerTradegatePage(isin: string, headers: Record<string,string>) {
  const query = `site:marketscreener.com \"${isin}\" Tradegate ETF`;
  const searchUrls = [
    `https://www.marketscreener.com/search/?q=${encodeURIComponent(isin)}`,
    `https://de.marketscreener.com/suchen/wertpapiere?q=${encodeURIComponent(isin)}`,
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
    `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
  ];
  const candidates: string[] = [];

  for (const searchUrl of searchUrls) {
    try {
      const r = await fetch(searchUrl, { headers, redirect: 'follow', signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const html = await r.text();
      for (const m of html.matchAll(/href=["']([^"']+)["']/gi)) {
        const abs = normalizeSearchHref(r.url || searchUrl, m[1]);
        if (abs && !candidates.includes(abs)) candidates.push(abs);
      }
      // Some search engines expose result URLs as plain text rather than hrefs.
      for (const m of html.matchAll(/https?:\/\/[^\s"'<>]+marketscreener\.com\/[^\s"'<>]+/gi)) {
        const raw = m[0].replace(/&amp;/gi, '&');
        if (isMarketScreenerInstrumentUrl(raw) && !candidates.includes(raw)) candidates.push(raw);
      }
    } catch { /* try next discovery source */ }
  }
  return candidates.slice(0, 20);
}

async function fetchMarketScreenerTradegateClose(isin: string, cachedUrl: string | null = null) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/153 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9,es;q=0.8',
    'Cache-Control': 'no-cache',
  };

  const directCandidates: string[] = [];
  if (cachedUrl && isMarketScreenerInstrumentUrl(cachedUrl)) {
    const parsed=await parseMarketScreenerTradegatePage(cachedUrl,isin,headers);
    if(parsed)return parsed;
    directCandidates.push(cachedUrl);
  }

  const discovered = await discoverMarketScreenerTradegatePage(isin, headers);
  for (const u of discovered) if (!directCandidates.includes(u)) directCandidates.push(u);

  for (const baseUrl of directCandidates) {
    const urls = [baseUrl, `${baseUrl.replace(/\/$/, '')}/quotes/`, `${baseUrl.replace(/\/$/, '')}/cotizaciones/`];
    for (const sourceUrl of urls) {
      const parsed = await parseMarketScreenerTradegatePage(sourceUrl, isin, headers);
      if (parsed) return parsed;
    }
  }

  return { ok: false, sourceUrl: cachedUrl, close: null, priceDate: null, source: null };
}


function proxyListingScore(target: any, candidate: any) {
  if (!candidate || candidate.provider_symbol === target?.provider_symbol || isTradegateListing(candidate)) return -1e9;
  let score = 0;
  const tc = String(target?.currency || "").toUpperCase();
  const cc = String(candidate?.currency || "").toUpperCase();
  const ex = String(candidate?.exchange_code || "").toUpperCase();
  if (tc && cc && tc === cc) score += 1000;
  if (ex === "XETRA") score += 300;
  if (ex === "F") score += 150;
  if (String(candidate?.ticker || "").toUpperCase() === String(target?.ticker || "").toUpperCase()) score += 100;
  if (candidate?.is_primary === true) score += 50;
  if (String(candidate?.source || "").includes("EODHD")) score += 30;
  return score;
}

function chooseProxyListing(target: any, listings: any[]) {
  const candidates = (listings || [])
    .filter((l: any) => l?.provider_symbol && String(l.provider_symbol).includes(".") && !isTradegateListing(l) && l.provider_symbol !== target?.provider_symbol)
    .map((l: any) => ({ listing: l, score: proxyListingScore(target, l) }))
    .filter((x: any) => x.score > -1e8)
    .sort((a: any, b: any) => b.score - a.score);
  return candidates[0]?.listing ?? null;
}

function daysBetween(a: string, b: string) {
  return Math.abs(new Date(`${a}T00:00:00Z`).getTime() - new Date(`${b}T00:00:00Z`).getTime()) / 86400000;
}

function nearestRowByDate(rows: any[], date: string, maxGapDays = 7) {
  let best: any = null;
  for (const row of rows || []) {
    if (!row?.price_date || !Number.isFinite(Number(row?.price))) continue;
    const gap = daysBetween(row.price_date, date);
    if (gap > maxGapDays) continue;
    if (!best || gap < best.gap || (gap === best.gap && row.price_date <= date && best.row.price_date > date)) best = { row, gap };
  }
  return best?.row ?? null;
}

function nearestFxByDate(rows: any[], date: string, maxGapDays = 5) {
  let best: any = null;
  for (const row of rows || []) {
    if (!row?.date || !Number.isFinite(Number(row?.price))) continue;
    const gap = daysBetween(row.date, date);
    if (gap > maxGapDays) continue;
    if (!best || gap < best.gap || (gap === best.gap && row.date <= date && best.row.date > date)) best = { row, gap };
  }
  return best?.row ?? null;
}

// Proveedores públicos; identidad, moneda y mercado se validan antes de guardar.
type PublicPoint={date:string;price:number};
type PublicSeries={source:string;url:string;currency:string;name?:string;rows:PublicPoint[];meta?:any;replace?:boolean};
const PUBLIC_HEADERS={'User-Agent':'Mozilla/5.0 (compatible; MiCartera/0.16.0)','Accept':'application/json,text/html,*/*'};
let madridDayCache:any=null;
function madridToday(){const minute=Math.floor(Date.now()/60000);if(madridDayCache?.minute===minute)return madridDayCache.day;const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());madridDayCache={minute,day};return day}
function shiftDay(s:string,n:number){const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function checkedDate(x:unknown){const s=String(x??'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s||s>madridToday())throw Error('Fecha del proveedor no válida: '+JSON.stringify(String(x??'').slice(0,60)));return s}
function checkedPrice(x:unknown){const n=Number(x);if(!Number.isFinite(n)||n<=0)throw Error('Precio del proveedor no válido');return n}
function uniquePoints(points:PublicPoint[]){const m=new Map<string,PublicPoint>();for(const p of points){checkedDate(p.date);checkedPrice(p.price);const old=m.get(p.date);if(old&&Math.abs(old.price-p.price)>1e-8)throw Error('Precios contradictorios para la misma fecha');m.set(p.date,p)}return [...m.values()].sort((a,b)=>a.date.localeCompare(b.date))}
async function publicResponse(u:string,options:RequestInit={}){const r=await fetch(u,{...options,headers:{...PUBLIC_HEADERS,...options.headers},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Proveedor HTTP '+r.status);return r}
async function publicJson(u:string,options:RequestInit={}){return await(await publicResponse(u,options)).json()}
function checkCurrency(actual:string,expected:string){if(actual!==expected)throw Error('La moneda de la fuente no coincide: '+actual+' / '+expected)}
const KUTXA_URL='https://clientes.kutxabank.es/default/ajax/2023.fondos-carteras/ajax-handler.php';
async function kutxaRead(fn:string,extra:any={}){const d=await publicJson(KUTXA_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fn,type:'Fondos de inversión',...extra})});if(d?.status!=='Success')throw Error('Kutxabank: respuesta no válida');return d}
async function kutxaSeries(isin:string,currency:string,from:string,initialized:boolean):Promise<PublicSeries>{
 checkCurrency('EUR',currency);
 const [catalog,latest]=await Promise.all([kutxaRead('get_products'),kutxaRead('get_last_values')]);
 const ids=catalog.data?.filter((x:any)=>x.prod_id===isin),vals=latest.data?.filter((x:any)=>x.prod_id===isin);
 if(ids?.length!==1||vals?.length!==1)throw Error('Kutxabank: ISIN no localizado de forma inequívoca');
 const last={date:checkedDate(vals[0].date),price:checkedPrice(vals[0].value)};
 let points:PublicPoint[]=[];
 if(!initialized){const h=await kutxaRead('get_chart_values',{productID:isin});if(!Array.isArray(h.data))throw Error('Kutxabank: histórico vacío');points=h.data.map((x:any)=>({date:checkedDate(x.date),price:checkedPrice(x.value)}));}
 else {for(let date=from;date<=last.date;date=shiftDay(date,1)){const d=await kutxaRead('get_value_by_date',{productID:isin,date});if(d.date&&d.value!=null){const real=checkedDate(d.date);if(real>date)throw Error('Kutxabank: fecha futura respecto a la consulta');points.push({date:real,price:checkedPrice(d.value)})}}}
 points=uniquePoints(points);const end=points.find(x=>x.date===last.date);if(end&&Math.abs(end.price-last.price)>1e-8)throw Error('Kutxabank: último VL e histórico no coinciden');points.push(last);
 // El proveedor incluye valores anteriores al lanzamiento en algunas clases. El suelo
 // procede de la ficha CNMV conocida para esta clase; no se inventan valores anteriores.
 const floor=isin==='ES0166778003'?'2024-01-12':'1900-01-01';
 return{source:'Kutxabank Gestión · VL oficial',url:KUTXA_URL,currency,name:String(ids[0].prod_name).trim(),rows:uniquePoints(points).filter(x=>x.date>=floor),replace:!initialized};
}
function parseBankPoints(html:string){const months=['january','february','march','april','may','june','july','august','september','october','november','december'];const spanish=['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];const points:PublicPoint[]=[];const currencies=new Set<string>();for(const m of html.matchAll(/<div class="fecha[^\"]*">([\s\S]*?)<\/div>\s*<div class="cantidad[^\"]*">([\s\S]*?)<\/div>/g)){const s=decodeHtml(m[1].replace(/<[^>]*>/g,'')).trim().split(/\s+/);let month=months.indexOf(s[1]?.toLowerCase());if(month<0)month=spanish.indexOf(s[1]?.toLowerCase());if(s.length!==3||month<0)throw Error('Bankinter: formato de fecha cambiado');const raw=decodeHtml(m[2].replace(/<[^>]*>/g,''));currencies.add(raw.includes('€')?'EUR':/\$/.test(raw)?'USD':raw.replace(/[\d,.\s-]/g,''));points.push({date:checkedDate(`${s[2]}-${String(month+1).padStart(2,'0')}-${s[0].padStart(2,'0')}`),price:checkedPrice(parseEuropeanNumber(raw.replace(/[^\d,.-]/g,'')))})}return {points:uniquePoints(points),currencies:[...currencies]}}
async function bankCatalogRecord(isin:string,currency:string){
 const identityUrl=new URL('https://allfunds-bankinter-components-back.webfg.com/v1/ms-api/security-detail');for(const[k,v]of Object.entries({isin,viewId:'MFsnapshot',responseViewFormat:'json',idtype:'isin',currencyId:currency,languageId:'es-ES',universeIds:'FOESP$$ALL_9612|ETALL$$ALL_9566|FOESP$$PEN_9565'}))identityUrl.searchParams.set(k,v);
 const data=await publicJson(identityUrl.href);const found=Array.isArray(data)?data.filter((x:any)=>x.Isin===isin):[];if(found.length!==1)throw Error('Bankinter: ISIN no localizado');const id=found[0];checkCurrency(id.Currency?.Id,currency);checkCurrency(id.LastPrice?.Currency?.Id,currency);
 if(id.InvestmentType!=='FD')throw Error('Bankinter: el identificador no corresponde a un fondo');
 return id;
}
// Only the historical NAV of the same class may replace an unavailable reader.
async function firstPublicSeries(isin:string,currency:string,to:string,known?:any):Promise<PublicSeries>{
 const url='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin+':'+currency);
 const v=known||await fetchVdos(isin);
 let anchor:PublicPoint|null=null;
 if(v.ok&&v.verifiedIsin===isin&&v.navCurrency===currency&&v.navDate&&v.nav){
  const date=checkedDate(v.navDate);
  if(date<=to&&date>=shiftDay(to,-7))anchor={date,price:checkedPrice(v.nav)};
 }
 try{
  const identity=ftHistoryIdentity(await(await publicResponse(url)).text(),isin,currency);
  const rows=uniquePoints(await ftHistoryWindow(identity,shiftDay(to,-28),to));
  if(!rows.length||rows.at(-1)!.date<shiftDay(to,-7))throw Error('FT: sin VL reciente para el alta');
  if(anchor){
   const common=rows.find(p=>p.date===anchor!.date);
   if(!common||Math.abs(common.price/anchor.price-1)>0.001||rows.at(-1)!.date===anchor.date)throw Error('Se prioriza el VL exacto de VDOS');
  }
  return {source:'Financial Times / Morningstar · VL diario',url,currency,rows,meta:{ft_symbol:identity.symbol,...(identity.inception?{history_inception:identity.inception}:{})}};
 }catch(error){
  if(!anchor)throw error;
  return {source:'VDOS · Quefondos',url:v.sourceUrl,currency,rows:[anchor],meta:{vdos_checked_date:anchor.date,...(v.inception?{history_inception:v.inception}:{})}};
 }
}
async function independentFtDaily(isin:string,currency:string,to:string,db:any):Promise<PublicSeries>{
 const anchors=await db(`fund_navs?isin=eq.${isin}&currency=eq.${currency}&select=nav_date,nav&order=nav_date.desc&limit=15`);
 if(anchors.length<3)throw Error('FT: faltan referencias independientes');
 const url='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin+':'+currency);
 const identity=ftHistoryIdentity(await(await publicResponse(url)).text(),isin,currency);
 const points=uniquePoints(await ftHistoryWindow(identity,anchors.at(-1).nav_date,to));
 const byDate=new Map(points.map(r=>[r.date,r.price]));
 let matches=0;
 for(const a of anchors){
  const price=byDate.get(a.nav_date);
  if(price===undefined)continue;
  if(Math.abs(price/checkedPrice(a.nav)-1)>0.001)throw Error('FT: discrepancia de VL '+a.nav_date);
  matches++;
 }
 if(matches<3)throw Error('FT: menos de tres fechas coincidentes');
 const rows=points.filter(r=>r.date>anchors[0].nav_date&&r.date<=to);
 if(!rows.length&&anchors[0].nav_date<shiftDay(to,-4))throw Error('FT: sin VL reciente');
 return {source:'Financial Times / Morningstar · VL diario',url,currency,rows,meta:{ft_symbol:identity.symbol,ft_matches:matches}};
}
async function bankSeriesWithAlternative(isin:string,currency:string,from:string,to:string):Promise<PublicSeries>{
 try{return await bankSeries(isin,currency,from,to)}catch(error){
  const reason=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220);
  try{
   const catalog=await bankCatalogRecord(isin,currency);
   const series=await ftCatalogSeries(isin,currency,from,to,catalog);
   return {...series,meta:{...series.meta,primary_source_error:reason}};
  }catch(alternative){throw Error(reason+' · FT: '+String(alternative).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220))}
 }
}
async function bankSeries(isin:string,currency:string,from:string,to:string):Promise<PublicSeries>{
 const id=await bankCatalogRecord(isin,currency);
 const div:{[k:string]:string}={EUR:'001',USD:'103'};if(!div[currency])throw Error('Bankinter: divisa no soportada');
 if(!id.Custom?.CustomInstitutionSecurityId)return await ftCatalogSeries(isin,currency,from,to,id);
 const jar=new Map<string,string>();
 async function session(u:string,init:RequestInit={}):Promise<Response>{for(let i=0;i<8;i++){const r=await fetch(u,{...init,redirect:'manual',headers:{...PUBLIC_HEADERS,Cookie:[...jar].map(([k,v])=>k+'='+v).join('; '),...init.headers},signal:AbortSignal.timeout(20000)});const cookies=(r.headers as any).getSetCookie?.()||[];for(const c of cookies){const first=c.split(';')[0],at=first.indexOf('=');jar.set(first.slice(0,at),first.slice(at+1))}if(r.status>=300&&r.status<400&&r.headers.get('location')){const next=new URL(r.headers.get('location')!,u);if(next.hostname!=='bancaonline.bankinter.com')throw Error('Bankinter: redirección inesperada');u=next.href;init={};continue}if(!r.ok)throw Error('Bankinter HTTP '+r.status);return r}throw Error('Bankinter: demasiadas redirecciones')}
 await session('https://bancaonline.bankinter.com/fondos/buscador_fondos.xhtml');
 const u=new URL('https://bancaonline.bankinter.com/fondos/valores-liquidativos.xhtml');for(const[k,v]of Object.entries({cod:String(id.Custom.CustomInstitutionSecurityId),div:div[currency],'faces-redirect':'true',fromView:'buscadorFondos',nombreFondo:id.LegalName}))u.searchParams.set(k,v as string);
 const html=await(await session(u.href)).text(),form=html.match(/<form[^>]*id="form1"[^>]*>[\s\S]*?<\/form>/)?.[0];if(!form)throw Error('Bankinter: formulario histórico no disponible');
 const params=new URLSearchParams();for(const input of form.matchAll(/<input\b[^>]*>/g)){const attrs:Object={};const a:any=attrs;for(const m of input[0].matchAll(/([\w:.]+)="([^\"]*)"/g))a[m[1]]=decodeHtml(m[2]);if(a.name)params.set(a.name,a.value||'')}
 const dm=(s:string)=>s.slice(8,10)+'/'+s.slice(5,7)+'/'+s.slice(0,4);params.set('form1:id_input',dm(from));params.set('form1:id_input2',dm(to));const action=new URL(decodeHtml(form.match(/action="([^\"]*)"/)?.[1]||''),u);if(action.hostname!==u.hostname)throw Error('Bankinter: acción inesperada');
 const page=await(await session(action.href,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Referer:u.href},body:params.toString()})).text();const parsed=parseBankPoints(page);if(parsed.currencies.some(x=>x!==currency))throw Error('Bankinter: moneda del histórico distinta');
 const latestDate=checkedDate(id.LastPrice.Date),latestPrice=checkedPrice(id.LastPrice.Value);const last=parsed.points.at(-1);
 // Una ficha exacta no basta: se rechaza la serie si discrepa del VL de esa clase.
 const anchor=parsed.points.find(x=>x.date===latestDate);if(anchor&&Math.abs(anchor.price/latestPrice-1)>0.0001)throw Error('Bankinter: la serie no coincide con el VL de esta clase');
 if(last&&last.date>latestDate&&!anchor)throw Error('Bankinter: falta el contraste de la serie con el VL de esta clase');
 // La rentabilidad acumulada no valida la identidad: los precios antiguos pueden diferir mucho del actual.
 // ISIN y divisa se contrastan en la ficha; se mantiene el contraste de VL cuando existe una fecha común.
 const rows=parsed.points.filter(x=>x.date>=from&&x.date<=to);if(parsed.points.length&&!rows.length&&to<latestDate)throw Error('Bankinter: no respetó el intervalo histórico solicitado');if(latestDate<=to&&latestDate>=from&&!rows.some(x=>x.date===latestDate))rows.push({date:latestDate,price:latestPrice});
 return{source:'Bankinter/Allfunds · VL histórico',url:u.href,currency,name:id.LegalName,rows:uniquePoints(rows),meta:{bank_code:id.Custom.CustomInstitutionSecurityId,...(providerInception(id)?{history_inception:providerInception(id)}:{})}};
}
function astroValue(v:any):any{if(Array.isArray(v)&&typeof v[0]==='number'){if(v[0]===1)return(v[1]||[]).map(astroValue);return astroValue(v[1])}if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,astroValue(x)]));return v}
async function guinnessSeries(isin:string,currency:string,from:string,to:string,meta:any):Promise<PublicSeries>{
 let slug=meta?.guinness_slug;
 async function query(s:string,date:string){const d=await publicJson(`https://www.guinnessgi.com/api/fund-prices/${encodeURIComponent(s)}?date=${date}`);return d}
 if(!slug){const html=await(await publicResponse('https://www.guinnessgi.com/funds/prices')).text();let funds:any[]=[];for(const p of html.matchAll(/props="([^\"]+)"/g)){try{const d=astroValue(JSON.parse(decodeHtml(p[1])));if(d.initialPrices&&Array.isArray(d.funds))funds=d.funds}catch{}}
 if(!funds.length)throw Error('Guinness: catálogo no disponible');for(let i=0;i<funds.length&&!slug;i+=3){const batch=await Promise.all(funds.slice(i,i+3).map(async(f:any)=>({id:f.id,data:await query(f.id,to)})));slug=batch.find((x:any)=>x.data.classes?.some((c:any)=>c.isinCode===isin))?.id}if(!slug)throw Error('Guinness: ISIN no localizado');}
 const points:PublicPoint[]=[];let name='';const dates:string[]=[];for(let date=from;date<=to;date=shiftDay(date,1))dates.push(date);for(let i=0;i<dates.length;i+=3){const batch=await Promise.all(dates.slice(i,i+3).map(async date=>({date,data:await query(slug,date)})));for(const {date,data:d} of batch){const classes=d.classes?.filter((c:any)=>c.isinCode===isin);if(classes?.length!==1)throw Error('Guinness: clase no localizada');const c=classes[0];checkCurrency(c.currencyCode,currency);const real=checkedDate(c.priceDate);if(real>date)throw Error('Guinness: fecha futura respecto a consulta');points.push({date:real,price:checkedPrice(c.navPrice)});name=String(d.name)+' '+String(c.name)}}
 return{source:'Guinness · VL oficial',url:'https://www.guinnessgi.com/funds/'+slug,currency,name,rows:uniquePoints(points).filter(x=>x.date>=from&&x.date<=to),meta:{guinness_slug:slug}};
}
const XETRA_PUBLIC_SALT='af5a8d16eb5dc49f8a72b26fd9185475c7a';
async function xetraJson(path:string,params:any){const u=new URL('https://api.live.deutsche-boerse.com/v1/data/'+path);for(const[k,v]of Object.entries(params))u.searchParams.set(k,String(v));const date=new Date().toISOString().slice(0,19)+'Z',minute=date.replace(/[-:T]/g,'').slice(0,12);const md5=(s:string)=>createHash('md5').update(s).digest('hex');return await publicJson(u.href,{headers:{Referer:'https://live.deutsche-boerse.com/','Client-Date':date,'X-Client-TraceId':md5(date+u.href+XETRA_PUBLIC_SALT),'X-Security':md5(minute)}})}
async function xetraMdsRows(isin:string,currency:string,from:string,to:string){
 const url='https://api.live.deutsche-boerse.com/v1/mdstokenservice/token',now=new Date().toISOString();
 const trace=createHash('sha256').update('/mdstokenservice/token@'+now+'W'+'ea65e63f-b88f-414f-b1a9-e035263c8b0f').digest('hex');
 const auth=await publicJson(url,{headers:{Referer:'https://live.deutsche-boerse.com/','X-Request-Datetime':now,'X-Request-Trace-ID':trace}});
 if(typeof auth?.token!=='string')throw Error('XETRA: no se obtuvo acceso público a datos diferidos');
 return await new Promise<PublicPoint[]>((resolve,reject)=>{
  const socket=new WebSocket('wss://api.live.deutsche-boerse.com/v1/mds/ws'),rows:PublicPoint[]=[];let finished=false,marketstate:any=null;
  const complete=(error:any=null)=>{if(finished)return;finished=true;clearTimeout(timer);try{socket.close()}catch{}if(error)reject(error);else try{resolve(uniquePoints(rows).filter(x=>x.date>=from&&x.date<=to))}catch(e){reject(e)}};
  const timer=setTimeout(()=>complete(Error('XETRA: tiempo de espera del histórico oficial agotado')),45000);
  const send=(data:any)=>socket.send(JSON.stringify(data));
  socket.onopen=()=>send({requestId:'auth',subscribeAuthentication:auth});
  socket.onerror=()=>complete(Error('XETRA: conexión con el servicio oficial no disponible'));
  socket.onclose=()=>{if(!finished)complete(Error('XETRA: conexión cerrada antes de completar el histórico'))};
  socket.onmessage=event=>{try{
   const d=JSON.parse(String(event.data));if(d.isError)throw Error('XETRA: el servicio oficial rechazó la consulta');
   if(d.requestId==='auth'&&d.dataAuthentication){if(!(d.dataAuthentication.secondsToLive>30))throw Error('XETRA: sesión pública sin vigencia suficiente');send({requestId:'identity',listMarketstates:{marketstateQueries:['DELAYED['+isin+','+currency+'@ETR]']}})}
   if(d.requestId==='identity'){
    if(d.dataMarketstate){const state=d.dataMarketstate;if(state.instrumentId!==isin||state.sourceId!=='ETR'||state.currency!==currency||state.marketstateId!==isin+','+currency+'@ETR')throw Error('XETRA: ISIN, mercado o divisa de la respuesta no coinciden');marketstate=state}
    if(d.isComplete){if(!marketstate)throw Error('XETRA: instrumento no localizado en el mercado solicitado');send({requestId:'history',listTimeseries:{resolution:'1D',marketstateId:marketstate.marketstateId,start:from+'T00:00:00.000Z',end:to+'T23:59:59.999Z',cleanSplits:false,cleanDividends:false,cleanDistributions:false,cleanSubscriptions:false,quality:'DELAYED'}})}
   }
   if(d.requestId==='history'){
    if(d.dataTimeseries){if(!marketstate)throw Error('XETRA: histórico sin identidad contrastada');const point=d.dataTimeseries;rows.push({date:checkedDate(point.date),price:checkedPrice(point.close)});if(rows.length>10000)throw Error('XETRA: intervalo demasiado grande')}
    if(d.isComplete)complete();
   }
  }catch(e){complete(e)}};
 });
}
async function xetraSeries(isin:string,currency:string,symbol:string,from:string,to:string):Promise<PublicSeries>{
 const info=await xetraJson('instrument_information',{isin});if(info.isin!==isin||!info.mics?.includes('XETR'))throw Error('XETRA: identidad o mercado no localizado');checkCurrency(info.mainCurrency,currency);if(symbol!==info.exchangeSymbol+'.XETRA')throw Error('XETRA: el símbolo no corresponde al ISIN');
 const rows=await xetraMdsRows(isin,currency,from,to);
 return{source:'Deutsche Börse · cierre XETRA',url:'https://live.deutsche-boerse.com/en/etf/'+info.slug,currency,name:info.instrumentName?.originalValue,rows,meta:{xetra_api:'mds-public-delayed'}};
}
function msPoints(d:any){if(d?.error||!Array.isArray(d.data))throw Error('MarketScreener: histórico no válido');return uniquePoints(d.data.map((r:any)=>{const date=String(r[0]||'').match(/data-date=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];if(!date)throw Error('MarketScreener: falta fecha explícita');return{date:checkedDate(date),price:checkedPrice(typeof r[4]==='number'?r[4]:String(r[4]).replace(/,/g,''))}}))}
const msPublicCookies=new Map<string,string>();
function msRefreshTarget(html:string,url:string){
 const meta=[...html.matchAll(/<meta\b[^>]*>/gi)].find(m=>/http-equiv\s*=\s*["']refresh["']/i.test(m[0]))?.[0];
 const content=meta?.match(/content\s*=\s*"([^"<>]+)"/i)?.[1]||meta?.match(/content\s*=\s*'([^'<>]+)'/i)?.[1];
 const match=content&&decodeHtml(content).match(/^\s*(\d+)\s*;\s*url\s*=\s*(.+?)\s*$/i);
 if(!match)return null;
 const next=new URL(match[2].replace(/^['"]|['"]$/g,''),url),previous=new URL(url);
 if(next.origin!==previous.origin||next.pathname!==previous.pathname)throw Error('MarketScreener: redirección intermedia inesperada');
 const wait=Number(match[1]);if(wait>10)throw Error('MarketScreener: espera intermedia demasiado larga');
 return {url:next.href,wait};
}
async function msPublicResponse(url:string,options:RequestInit={}){
 let target=url;
 for(let attempt=0;attempt<3;attempt++){
  const headers={...PUBLIC_HEADERS,...options.headers,...(msPublicCookies.size?{Cookie:[...msPublicCookies].map(([k,v])=>k+'='+v).join('; ')}:{})};
  const response=await fetch(target,{...options,headers,signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('MarketScreener HTTP '+response.status);
  for(const cookie of (response.headers as any).getSetCookie?.()||[]){const first=cookie.split(';')[0],at=first.indexOf('=');if(at>0)msPublicCookies.set(first.slice(0,at),first.slice(at+1))}
  const html=await response.clone().text(),refresh=msRefreshTarget(html,target);
  if(!refresh)return response;
  if(attempt===2)throw Error('MarketScreener: la página sigue en espera de redirección');
  await new Promise(resolve=>setTimeout(resolve,refresh.wait*1000));target=refresh.url;
 }
 throw Error('MarketScreener: no se completó la sesión pública');
}
function msListingIdentity(html:string,isin:string,currency:string,market:string){
 const title=decodeHtml(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]||'');
 if(!html.trim()||/access denied|request blocked|attention required/i.test(title))throw Error('MarketScreener: acceso automatizado bloqueado desde el servidor');
 const native=html.match(/<span[^>]*data-field=["']last["'][^>]*>[\s\S]{0,160}?<\/span>\s*<sup>\s*<span\b[^>]*>\s*([A-Z]{3})\s*<\/span>/)?.[1];
 if(!decodeHtml(html).includes(isin)||!new RegExp('\\b'+market+'\\b','i').test(title)||native!==currency)throw Error('MarketScreener: ISIN, mercado o divisa no coinciden');
 const marker=html.match(/data-fct-name=["']historicalDataTable["'][^>]*data-fct-attr=["']([^"']+)/);
 const decoded=decodeHtml(marker?.[1]||'');
 const code=decoded.match(/codezb["']?\s*:\s*(\d+)/)?.[1]||html.match(/historicalDataTable[\s\S]{0,180}codezb[^\d]*(\d+)/)?.[1];
 if(!code)throw Error('MarketScreener: identificador del histórico no localizado');
 return {code,name:title.split(' - ')[0]};
}
async function msListingWindow(code:string,url:string,end:string){
 const d=await(await msPublicResponse('https://www.marketscreener.com/api/quotes/historical/'+code,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Referer:url},body:new URLSearchParams({dateSearch:end}).toString()})).json();
 const rows=msPoints(d);if(rows.some(x=>x.date>end))throw Error('MarketScreener: fecha posterior a la solicitada');return rows;
}
async function tradegateSeries(isin:string,currency:string,from:string,to:string,meta:any):Promise<PublicSeries>{
 checkCurrency('EUR',currency);let url=meta?.ms_url;
 const candidates:string[]=url?[url]:await discoverMarketScreenerTradegatePage(isin,PUBLIC_HEADERS);
 let identity:any=null,identityError='';for(const c of candidates){if(!/^https:\/\/(?:www\.)?marketscreener\.com\/quote\//.test(c))continue;
  const html=await(await msPublicResponse(c)).text();try{identity=msListingIdentity(html,isin,currency,'Tradegate');url=c;break}catch(error){identityError=String(error)}}
 if(!identity)throw Error(identityError.includes('acceso automatizado bloqueado')?identityError.replace(/^Error: /,''):'Tradegate: histórico para este ISIN y mercado no localizado');
 const rows:PublicPoint[]=[];let cursor=to;
 for(let attempt=0;cursor>=from&&attempt<40;attempt++){
  const batch=await msListingWindow(identity.code,url,cursor);if(!batch.length)break;rows.push(...batch);cursor=shiftDay(batch[0].date,-1);
 }
 if(cursor>=from&&rows.length)throw Error('Tradegate: intervalo histórico demasiado grande');
 const points=uniquePoints(rows).filter(x=>x.date>=from&&x.date<=to);if(!points.length){
  const error=Object.assign(Error('Tradegate: sin cierres en el intervalo'),{code:'TRADEGATE_EMPTY_INTERVAL',providerRows:rows.length,from,to});throw error;
 }
 return{source:'MarketScreener · cierre TRADEGATE',url,currency,name:identity.name,rows:points,meta:{ms_url:url}};
}
async function xetraSeriesWithFallback(isin:string,currency:string,symbol:string,from:string,to:string,db:any):Promise<PublicSeries>{
 let series:PublicSeries|null=null,reason='';
 try{series=await xetraSeries(isin,currency,symbol,from,to);if(series.rows.at(-1)?.date>=shiftDay(to,-4))return series;reason='El histórico oficial no alcanza el intervalo reciente'}catch(e){reason=String(e).slice(0,160)}
 if(isin!=='IE0007Y8Y157'||symbol!=='QUTM.XETRA'||currency!=='EUR'){
  if(series)return series;throw Error(reason);
 }
 const url='https://www.marketscreener.com/quote/etf/VANECK-QUANTUM-COMPUTING--189259112/quotes/';
 const identity=msListingIdentity(await(await msPublicResponse(url)).text(),isin,currency,'Xetra');
 const anchors=await db(`listing_prices?provider_symbol=eq.${encodeURIComponent(symbol)}&select=price_date,price&order=price_date.desc&limit=6`);
 if(!Array.isArray(anchors)||anchors.length<3)throw Error('XETRA: faltan tres cierres para contrastar la alternativa');
 const check=await msListingWindow(identity.code,url,anchors[0].price_date),byDate=new Map(check.map(x=>[x.date,x.price]));let matches=0;
 for(const anchor of anchors){const price=byDate.get(anchor.price_date);if(price===undefined)continue;if(Math.abs(price/checkedPrice(anchor.price)-1)>0.001)throw Error('XETRA: la alternativa discrepa del cierre guardado');matches++}
 if(matches<3)throw Error('XETRA: faltan tres fechas comunes para contrastar la alternativa');
 let cursor=to;const rows:PublicPoint[]=[];
 for(let n=0;cursor>=from&&n<40;n++){const batch=await msListingWindow(identity.code,url,cursor);if(!batch.length)break;rows.push(...batch);cursor=shiftDay(batch[0].date,-1)}
 if(cursor>=from&&rows.length)throw Error('XETRA: intervalo alternativo demasiado grande');
 const points=uniquePoints(rows).filter(x=>x.date>=from&&x.date<=to);
 if(!points.length||points.at(-1)!.date<shiftDay(to,-4))throw Error('XETRA: la alternativa tampoco devuelve cierres recientes');
 return {source:'MarketScreener · cierre XETRA',url,currency,name:identity.name,rows:points,meta:{xetra_fallback_url:url,primary_source_error:reason}};
}
function parseTradegateClosedSnapshot(html:string,isin:string,currency:string,today=madridToday()){
 const identity=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>[...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell=>decodeHtml(cell[1]).trim())).filter(cells=>cells.length===4&&cells[2]===isin);
 if(identity.length!==1||identity[0][3]!==currency)throw Error('Tradegate: ISIN o moneda de la ficha oficial no coinciden');
 const date=html.match(/id=["']rt_datum["'][^>]*>\s*(\d{2})\/(\d{2})\/(\d{4})/i);
 const raw=html.match(/id=["']last["'][^>]*>\s*([0-9.,]+)/i)?.[1];
 if(!date||!raw)throw Error('Tradegate: fecha o último precio oficial no localizados');
 const day=checkedDate(date[3]+'-'+date[2]+'-'+date[1]),price=checkedPrice(parseDecimal(raw));
 return {date:day,price,closed:day<today};
}
async function tradegateRecentSeries(isin:string,currency:string,from:string,to:string,meta:any,db:any):Promise<PublicSeries>{
 checkCurrency('EUR',currency);const url='https://www.tradegatebsx.com/orderbuch.php?isin='+encodeURIComponent(isin)+'&lang=en';
 let reason='';try{
  const snapshot=parseTradegateClosedSnapshot(await(await publicResponse(url)).text(),isin,currency);
  if(snapshot.closed&&snapshot.date>=from&&snapshot.date<=to&&snapshot.date>=shiftDay(to,-4))return {source:'Tradegate BSX · último cierre oficial',url,currency,rows:[{date:snapshot.date,price:snapshot.price}],meta:{official_tradegate_snapshot:true}};
  const previous=(await db(`listing_prices?provider_symbol=eq.${encodeURIComponent('TRADEGATE:'+isin)}&select=price_date&order=price_date.desc&limit=1`))[0];
  if(snapshot.date>to&&previous?.price_date>=shiftDay(to,-4))return {source:'Tradegate BSX · último cierre oficial',url,currency,rows:[],meta:{official_tradegate_snapshot:true,intraday_price_ignored:snapshot.date}};
  reason='Tradegate: no se publicó un cierre reciente del intervalo solicitado';
 }catch(e){reason=String(e).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,180)}
 try{return await tradegateSeries(isin,currency,from,to,meta)}catch(e){throw Error(reason+' · '+String(e).slice(0,160))}
}
// XLSX público de Santander. Lectura ZIP/XML sin dependencias descargadas en producción.
async function unzipPublicXlsx(buffer:ArrayBuffer){const a=new Uint8Array(buffer),v=new DataView(buffer),files=new Map<string,string>();let e=a.length-22;while(e>=Math.max(0,a.length-65557)&&v.getUint32(e,true)!==0x06054b50)e--;if(e<0)throw Error('Santander: XLSX no válido');let p=v.getUint32(e+16,true);const count=v.getUint16(e+10,true);if(count>100)throw Error('Santander: archivo inesperado');for(let i=0;i<count;i++){if(v.getUint32(p,true)!==0x02014b50)throw Error('Santander: ZIP no válido');const method=v.getUint16(p+10,true),size=v.getUint32(p+20,true),rawsize=v.getUint32(p+24,true),nl=v.getUint16(p+28,true),el=v.getUint16(p+30,true),cl=v.getUint16(p+32,true),offset=v.getUint32(p+42,true),name=new TextDecoder().decode(a.slice(p+46,p+46+nl));if(rawsize>8e6)throw Error('Santander: archivo demasiado grande');const start=offset+30+v.getUint16(offset+26,true)+v.getUint16(offset+28,true);if(name==='xl/sharedStrings.xml'||name==='xl/worksheets/sheet1.xml'){const bytes=a.slice(start,start+size);let out:ArrayBuffer;if(method===8)out=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();else if(method===0)out=bytes.buffer;else throw Error('Santander: compresión no soportada');if(out.byteLength!==rawsize)throw Error('Santander: ZIP incompleto');files.set(name,new TextDecoder().decode(out))}p+=46+nl+el+cl}return files}
function parseSantanderMatrix(matrix:any[][]){
 const norm=(x:any)=>String(x??'').replace(/\u00a0/g,' ').trim();
 const header=matrix.findIndex(r=>r.some(x=>/^(Cierre|Close)$/i.test(norm(x))));
 if(header<0){
  if(!matrix.some(r=>r.some(x=>norm(x))))return [];
  const preview=matrix.slice(0,8).map(r=>r.map(norm).join(' | ')).join(' / ').slice(0,180);
  if(matrix.length<=8&&matrix.some(r=>r.some(x=>/^(sin datos|no data|no data available|no hay datos disponibles)[.!]?$/i.test(norm(x)))))return [];
  throw Error('Santander: columna de cierre no localizada. Cabeceras: '+preview);
 }
 const cols=matrix[header],datecol=cols.findIndex(x=>/^(Fecha|Date)$/i.test(norm(x))),closecol=cols.findIndex(x=>/^(Cierre|Close)$/i.test(norm(x)));
 if(datecol<0)throw Error('Santander: columna de fecha no localizada');
 const points:PublicPoint[]=[];
 for(const r of matrix.slice(header+1)){
  if(!norm(r[datecol])&&!norm(r[closecol]))continue;
  if(!norm(r[datecol])||!norm(r[closecol]))throw Error('Santander: fila incompleta');
  const raw=norm(r[datecol]);let date;
  if(/^\d{4}-\d{2}-\d{2}$/.test(raw))date=raw;
  else if(/^\d+(\.\d+)?$/.test(raw))date=new Date(Date.UTC(1899,11,30)+Number(raw)*86400000).toISOString().slice(0,10);
  else {const m=raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);if(!m)throw Error('Santander: formato de fecha cambiado: '+raw.slice(0,50));date=m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0')}
  points.push({date:checkedDate(date),price:checkedPrice(r[closecol])});
 }
 return uniquePoints(points);
}
function santanderSheetMatrix(sheet:string,strings:string[]){
 const matrix:any[][]=[];
 for(const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
  const out:any[]=[];
  for(const c of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){
   const ref=c[1].match(/\br="([A-Z]+)\d+"/)?.[1];if(!ref)continue;
   let idx=0;for(const ch of ref)idx=idx*26+ch.charCodeAt(0)-64;
   const raw=c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1]||'';
   out[idx-1]=/\bt="s"/.test(c[1])?strings[Number(raw)]:/\bt="inlineStr"/.test(c[1])?decodeHtml([...c[2].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(x=>x[1]).join('')):raw;
  }
  matrix.push(out);
 }
 return matrix;
}
async function parseSantanderXlsx(bytes:ArrayBuffer){
 const f=await unzipPublicXlsx(bytes),strings=[...(f.get('xl/sharedStrings.xml')||'').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m=>decodeHtml([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(x=>x[1]).join(''))),sheet=f.get('xl/worksheets/sheet1.xml');
 if(!sheet)throw Error('Santander: hoja no encontrada');
 return parseSantanderMatrix(santanderSheetMatrix(sheet,strings));
}
async function santanderSeries(isin:string,currency:string,from:string,to:string):Promise<PublicSeries>{
 if(isin!=='ES0113900J37')throw Error('Santander: instrumento no validado');checkCurrency('EUR',currency);
 const base='https://tools.eurolandir.com/tools/SPLookup2/';const u=new URL(base+'download/excel/');for(const[k,v]of Object.entries({lang:'es',companyCode:'es-bsd',v:'',fromDate:shiftDay(from,-1),toDate:shiftDay(to,2),currency:'EUR',shares:'60128;ES0113900J37;28;EUR'}))u.searchParams.set(k,v);const r=await publicResponse(u.href);const rows=await parseSantanderXlsx(await r.arrayBuffer());return{source:'Santander/Euroland · cierre Madrid',url:'https://www.santander.com/es/accionistas-e-inversores/accion-santander/cotizacion-historica',currency,name:'Banco Santander S.A.',rows:rows.filter(x=>x.date>=from&&x.date<=to)};
}
function bankCatalogNav(isin:string,record:any){
 try{
  if(record?.Isin!==isin||record.InvestmentType!=='FD'||!validCurrency(record.Currency?.Id))return null;
  checkCurrency(record.LastPrice?.Currency?.Id,record.Currency.Id);
  return {date:checkedDate(record.LastPrice.Date),nav:checkedPrice(record.LastPrice.Value),currency:record.Currency.Id,source:'Bankinter/Allfunds · último VL',fetched_at:new Date().toISOString()};
 }catch{return null}
}
async function initialFundQuote(isin:string,found:any,db:any){
 if(found.listings.length||found.fund.instrument_type!=='FUND')return null;
 async function stored(){
  const row=(await db(`fund_navs?isin=eq.${isin}&select=nav_date,nav,currency,source,fetched_at&order=nav_date.desc&limit=1`))[0];
  if(!row)return null;checkCurrency(row.currency,found.fund.currency);
  return {date:checkedDate(row.nav_date),nav:checkedPrice(row.nav),currency:row.currency,source:row.source,fetched_at:row.fetched_at};
 }
 const prior=await stored();if(prior)return prior;
 let quote=found.latest_nav;
 if(!quote){
  try{
   const first=await firstPublicSeries(isin,found.fund.currency,madridToday(),found.vdos);
   const last=first.rows.at(-1)!;
   quote={date:last.date,nav:last.price,currency:first.currency,source:first.source};
  }catch{return null}
 }
 checkCurrency(quote.currency,found.fund.currency);
 const date=checkedDate(quote.date),nav=checkedPrice(quote.nav);
 // Seed one validated published NAV for a new fund. Existing prices win races;
 // metadata lookup never overwrites a NAV or starts a history download.
 await db('fund_navs?on_conflict=isin,nav_date',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},
  body:JSON.stringify({isin,nav_date:date,nav,currency:quote.currency,source:quote.source,fetched_at:new Date().toISOString()})});
 return await stored();
}
async function persistCatalogNav(isin:string,currency:string,quote:any,db:any){
 checkCurrency(quote.currency,currency);
 if(quote.source!=='Bankinter/Allfunds · último VL')throw Error('Fuente del VL de catálogo no válida');
 await db('fund_navs?on_conflict=isin,nav_date',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},
  body:JSON.stringify({isin,nav_date:checkedDate(quote.date),nav:checkedPrice(quote.nav),currency,source:quote.source,fetched_at:new Date().toISOString()})});
}
async function publicIdentity(isin:string):Promise<any>{
 // Alta genérica: los catálogos declaran el ISIN y la moneda. No se consulta EODHD.
 try{const catalog=await kutxaRead('get_products');const id=catalog.data?.filter((x:any)=>x.prod_id===isin);if(id?.length===1){let latest_nav:any=null;try{const last=(await kutxaRead('get_last_values')).data?.filter((x:any)=>x.prod_id===isin);if(last?.length===1)latest_nav={date:checkedDate(last[0].date),nav:checkedPrice(last[0].value),currency:'EUR',source:'Kutxabank Gestión · VL oficial',fetched_at:new Date().toISOString()}}catch{}return{fund:{isin,name:String(id[0].prod_name).trim(),manager:'Kutxabank Gestión',currency:'EUR',instrument_type:'FUND',metadata_source:'Kutxabank · catálogo'},listings:[],latest_nav}}}catch{}
 try{const u=new URL('https://allfunds-bankinter-components-back.webfg.com/v1/ms-api/security-detail');for(const[k,v]of Object.entries({isin,viewId:'MFsnapshot',responseViewFormat:'json',idtype:'isin',languageId:'es-ES',universeIds:'FOESP$$ALL_9612|ETALL$$ALL_9566|FOESP$$PEN_9565'}))u.searchParams.set(k,v);const d=await publicJson(u.href),ids=Array.isArray(d)?d.filter((x:any)=>x.Isin===isin):[];if(ids.length===1&&validFundName(ids[0].LegalName)&&validCurrency(ids[0].Currency?.Id)&&ids[0].InvestmentType==='FD'){const f=ids[0];return{fund:{isin,name:f.LegalName,manager:/Guinness/i.test(f.LegalName)?'Guinness':null,currency:f.Currency.Id,instrument_type:'FUND',metadata_source:'Bankinter/Allfunds · catálogo'},listings:[],latest_nav:bankCatalogNav(isin,f)}}}catch{}
 try{const info=await xetraJson('instrument_information',{isin});if(info.isin===isin&&validCurrency(info.mainCurrency)&&info.mics?.includes('XETR')){const symbol=info.exchangeSymbol+'.XETRA',now=new Date().toISOString(),kind=/etf/i.test(String(info.instrumentTypeKey))?'ETF':'STOCK';const listing={isin,provider_symbol:symbol,ticker:info.exchangeSymbol,exchange_code:'XETRA',exchange_name:'XETRA',currency:info.mainCurrency,instrument_type:kind,is_primary:true,source:'Deutsche Börse · catálogo',fetched_at:now};const listings:any[]=[listing];try{const tg=await fetchTradegate(isin);if(tg.ok&&tg.currency==='EUR')listings.push({isin,provider_symbol:'TRADEGATE:'+isin,ticker:tg.ticker,exchange_code:'TRADEGATE',exchange_name:'Tradegate',currency:'EUR',instrument_type:'ETF',is_primary:false,source:'Tradegate · catálogo',fetched_at:now})}catch{}return{fund:{isin,name:info.instrumentName?.originalValue||isin,currency:info.mainCurrency,instrument_type:kind,metadata_source:'Deutsche Börse · catálogo'},listings}}}catch{}
 const v=await fetchVdos(isin);if(v.ok&&'verifiedIsin' in v&&v.verifiedIsin===isin&&validFundName(v.name)&&validCurrency(v.navCurrency))return{vdos:v,fund:{isin,name:v.name,currency:v.navCurrency,manager:v.manager,instrument_type:'FUND',metadata_source:'VDOS/Quefondos'},listings:[]};
 try{
  const page=await(await publicResponse('https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin))).text();
  const currency=page.match(/header__symbol[^>]*>\s*<span>[A-Z0-9]{12}:([A-Z]{3})<\/span>/)?.[1];
  const name=decodeHtml(page.match(/<h1[^>]*mod-tearsheet-overview__header__name[^>]*>([^<]+)<\/h1>/)?.[1]||'').trim();
  if(currency&&validCurrency(currency)&&validFundName(name)&&!/\b(?:ETF|ETN|ETC)\b/i.test(name)){
   ftHistoryIdentity(page,isin,currency);
   return {fund:{isin,name,currency,instrument_type:'FUND',metadata_source:'Financial Times / Morningstar'},listings:[],vdos:v};
  }
 }catch{}
 throw Error('El ISIN no figura en los catálogos públicos disponibles. No se ha consumido EODHD.');
}
async function storeDailyFx(currency:string,db:any){
 if(currency==='EUR')return;
 const last=(await db(`market_fx_rates?currency=eq.${currency}&select=rate_date&order=rate_date.desc&limit=1`))[0];
 let from=last?shiftDay(last.rate_date,-3):`${new Date().getUTCFullYear()-1}-01-01`;
 {const firstFx=(await db(`market_fx_rates?currency=eq.${currency}&select=rate_date&order=rate_date.asc&limit=1`))[0]?.rate_date;const earliest=(await db(`fund_navs?currency=eq.${currency}&select=nav_date&order=nav_date.asc&limit=1`))[0]?.nav_date;if(earliest&&(!firstFx||earliest<firstFx)&&earliest<from)from=earliest<'1999-01-04'?'1999-01-04':shiftDay(earliest,-7)}
 const u=new URL('https://api.frankfurter.dev/v2/providers/ecb/rates');for(const[k,v]of Object.entries({from,to:madridToday(),base:currency.toLowerCase(),quotes:'eur'}))u.searchParams.set(k,v);
 const data=await publicJson(u.href);if(!Array.isArray(data)||!data.length)throw Error('BCE: tipos de cambio no disponibles');const rows=data.map((x:any)=>{if(String(x.base).toUpperCase()!==currency||String(x.quote).toUpperCase()!=='EUR')throw Error('BCE: par de divisas no válido');return{currency,rate_date:checkedDate(x.date),rate:checkedPrice(x.rate),source:'BCE vía Frankfurter',fetched_at:new Date().toISOString()}});
 for(let i=0;i<rows.length;i+=250)await db('market_fx_rates?on_conflict=currency,rate_date',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(rows.slice(i,i+250))});
}
// Symbol checked against the provider's own Myinvestor Nasdaq 100 FI page.
// This map is intentionally explicit: never guess a fund class from a similar name.
function ftHistoryIdentity(page:string,isin:string,currency:string){
 const text=(s:string)=>decodeHtml(s.replace(/<[^>]*>/g,'')).trim();
 const ticker=page.match(/<div[^>]*class="[^"]*mod-tearsheet-overview__header__symbol[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
 if(!ticker||text(ticker)!==isin+':'+currency)throw Error('FT: ficha exacta de esta clase y divisa no disponible');
 const tag=page.match(/<div\b[^>]*data-module-name="HistoricalPricesApp"[^>]*>/)?.[0];
 const raw=tag?.match(/data-mod-config="([^"]+)"/)?.[1];
 if(!raw)throw Error('FT: configuración del histórico no localizada');
 const config=JSON.parse(decodeHtml(raw));
 if(!/^\d+$/.test(config.symbol))throw Error('FT: identificador del histórico no válido');
 const inception=config.inception?checkedDate(config.inception):null;
 return {symbol:String(config.symbol),isin,currency,inception};
}
function parseFtHistory(data:any,from:string,to:string){
 if(typeof data?.html!=='string')throw Error('FT: respuesta histórica no válida');
 if(data.html.trim()&&!/<tr\b/.test(data.html))throw Error('FT: contenido inesperado en lugar de cotizaciones');
 const rows:PublicPoint[]=[];
 const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
 for(const match of data.html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)){
  const cells=[...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((x:any)=>x[1]);
  if(cells.length!==6)throw Error('FT: columnas del histórico cambiadas');
  const dateText=cells[0].match(/<span[^>]*class="mod-ui-hide-small-below"[^>]*>([^<]+)<\/span>/)?.[1];
  const parts=dateText&&decodeHtml(dateText).trim().match(/^\w+, (\w+) (\d{1,2}), (\d{4})$/);
  const month=parts?months.indexOf(parts[1]):-1;
  if(!parts||month<0)throw Error('FT: fecha del histórico no válida');
  const date=checkedDate(parts[3]+'-'+String(month+1).padStart(2,'0')+'-'+parts[2].padStart(2,'0'));
  if(date<from||date>to)throw Error('FT: la respuesta no respeta el intervalo solicitado');
  const price=checkedPrice(Number(decodeHtml(cells[4].replace(/<[^>]*>/g,'')).replace(/,/g,'').trim()));
  rows.push({date,price});
 }
 return uniquePoints(rows);
}
async function ftHistoryWindow(identity:any,from:string,to:string){
 const u=new URL('https://markets.ft.com/data/equities/ajax/get-historical-prices');
 u.searchParams.set('startDate',from.replace(/-/g,'/'));u.searchParams.set('endDate',to.replace(/-/g,'/'));u.searchParams.set('symbol',identity.symbol);
 const referer='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(identity.isin+':'+identity.currency);
 return parseFtHistory(await publicJson(u.href,{headers:{Referer:referer}}),from,to);
}
async function ftCatalogSeries(isin:string,currency:string,from:string,to:string,catalog:any):Promise<PublicSeries>{
 const anchor=bankCatalogNav(isin,catalog);
 if(!anchor||anchor.currency!==currency)throw Error('FT: falta un VL publicado de esta clase para contrastar la alternativa');
 const url='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin+':'+currency);
 const identity=ftHistoryIdentity(await(await publicResponse(url)).text(),isin,currency);
 const floor=[providerInception(catalog),identity.inception].filter(Boolean).sort()[0] as string|undefined;
 const end=to;
 const start=[from,shiftDay(end,-364),...(floor?[floor]:[])].sort().at(-1)!;
 const rows=start<=end?await ftHistoryWindow(identity,start,end):[];
 // The exact ISIN and currency must match on both fiches. Validate the same
 // published NAV date even when the requested year contains no recent prices.
 const check=rows.find(x=>x.date===anchor.date)||(await ftHistoryWindow(identity,anchor.date,anchor.date)).find(x=>x.date===anchor.date);
 if(!check)throw Error('FT: falta la misma fecha publicada para contrastar el VL de la clase');
 if(Math.abs(check.price/anchor.nav-1)>0.001)throw Error('FT: el VL no coincide con la clase del catálogo en la misma fecha');
 return {source:'Financial Times / Morningstar · VL histórico',url,currency,name:catalog.LegalName,rows,
  meta:{...(floor?{history_inception:floor}:{}),ft_symbol:identity.symbol,history_provider:'ft',catalog_nav:anchor}};
}
async function verifiedFtHistory(isin:string,currency:string,earliest:string,documentedFloor:string,previous:any,db:any){
 const url='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin+':'+currency);
 const page=await(await publicResponse(url)).text(),identity=ftHistoryIdentity(page,isin,currency);
 const classFloor=[documentedFloor,identity.inception].filter(Boolean).sort()[0] as string;
 if(!classFloor||classFloor==='1900-01-01')throw Error('FT: falta un inicio documentado para comprobar la cobertura');
 const gap=previous.repair_gap;
 if(gap&&(checkedDate(gap.from)<classFloor||checkedDate(gap.from)>checkedDate(gap.to)))throw Error('FT: intervalo de reparación no válido');
 const floor=gap?checkedDate(gap.from):classFloor,ceiling=gap?checkedDate(gap.to):shiftDay(earliest,-1);
 const end=gap?(gap.next_to?checkedDate(gap.next_to):ceiling):previous.alternative_source==='ft'&&previous.next_to?previous.next_to:ceiling;
 const to=end<ceiling?end:ceiling;
 if(to<floor)throw Error('FT: no queda un intervalo anterior para comprobar');
 const from=shiftDay(to,-364)>floor?shiftDay(to,-364):floor;
 const anchors=await db(`fund_navs?isin=eq.${isin}&select=nav_date,nav&order=nav_date.desc&limit=30`);
 if(!Array.isArray(anchors)||anchors.length<3)throw Error('FT: faltan tres VL guardados para contrastar la clase');
 let remaining=[...new Set(anchors.map((x:any)=>checkedDate(x.nav_date)))].sort().reverse() as string[];
 const matched=new Set<string>();
 // Sparse stored prices can span years. Request separate bounded windows;
 // retain the three-date requirement and a maximum of three validation calls.
 for(let attempt=0;remaining.length&&attempt<3&&matched.size<3;attempt++){
  const end=remaining[0],lower=shiftDay(end,-364),group=remaining.filter(x=>x>=lower);
  remaining=remaining.filter(x=>x<lower);
  const recent=await ftHistoryWindow(identity,group.at(-1)!,end);
  const byDate=new Map(recent.map(x=>[x.date,x.price]));
  for(const anchor of anchors){const price=byDate.get(anchor.nav_date);if(price==null)continue;
   if(Math.abs(price/checkedPrice(anchor.nav)-1)>0.001)throw Error('FT: el VL no coincide con la clase guardada en la misma fecha');matched.add(anchor.nav_date);
  }
 }
 const matches=matched.size;
 if(matches<3)throw Error('FT: faltan tres fechas comunes para contrastar la serie');
 const rows=await ftHistoryWindow(identity,from,to);
 if(gap&&!rows.length){
  // An empty, successfully validated provider window is a source limitation.
  // Record it without blocking recovery of other, unrelated missing periods.
  return {series:{source:'Financial Times / Morningstar · VL histórico',url,currency,rows:[]},history:{...previous,
   status:'available',repair_gap:null,coverage_audit:null,next_to:null,error:null,
   unavailable_intervals:[...(previous.unavailable_intervals||[]),{from,to,source:'FT',checked_at:new Date().toISOString()}]}};
 }
 const next=shiftDay(rows[0]?.date||from,-1),first=rows[0]?.date||earliest;
 const reached=next<floor,complete=reached&&first<=shiftDay(floor,14);
 const history={...previous,version:1,alternative_source:'ft',ft_symbol:identity.symbol,ft_inception:identity.inception,
  status:reached?(complete?'available':'unavailable'):'pending',first_date:gap?earliest:first,requested_floor:classFloor,next_to:reached?null:next,
  ...(gap?{repair_gap:reached?null:{...gap,next_to:next},coverage_audit:null}:{}),
  source:'Financial Times / Morningstar · VL histórico',checked_at:new Date().toISOString(),
  error:reached&&!complete?'FT: la serie no alcanza el inicio documentado; histórico incompleto':null};
 return {series:{source:history.source,url,currency,rows} as PublicSeries,history};
}
const SMART_ENERGY_HISTORY_URL='https://www.investing.com/funds/ie0006tui4g7-historical-data';
function investingSmartIdentity(page:string,isin:string,currency:string){
 if(isin!=='IE0006TUI4G7'||currency!=='EUR')throw Error('Investing: alternativa no validada para esta clase');
 const details=page.match(/<div class="right general-info">([\s\S]*?)<div id="quotes_summary_secondary_data">/)?.[1];
 const text=decodeHtml((details||'').replace(/<[^>]*>/g,' ')).replace(/\s+/g,' ').trim();
 const native=page.match(/Currency in\s*<span[^>]*>\s*([A-Z]{3})\s*<\/span>/)?.[1];
 if(!/Type:\s*Fund\b/.test(text)||!new RegExp('ISIN:\\s*'+isin+'\\b').test(text)||native!==currency)throw Error('Investing: tipo, ISIN o divisa no coinciden');
 const config=page.match(/window\.histDataExcessInfo\s*=\s*\{([\s\S]*?)\}/)?.[1]||'';
 const id=config.match(/pairId:\s*(\d+)/)?.[1],sml=config.match(/smlId:\s*(\d+)/)?.[1];
 if(!id||!sml)throw Error('Investing: identificadores del histórico no localizados');
 return {id,sml,isin,currency,url:SMART_ENERGY_HISTORY_URL};
}
function parseInvestingHistory(page:string,from:string,to:string){
 const table=page.match(/<table\b[^>]*\bid=["']curr_table["'][^>]*>([\s\S]*?)<\/table>/)?.[1];
 if(!table||!table.includes('data-col-name="date"')||!table.includes('data-col-name="price"'))throw Error('Investing: tabla diaria no disponible');
 const body=table.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
 if(body===undefined)throw Error('Investing: cuerpo del histórico no disponible');
 const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],rows:PublicPoint[]=[];
 for(const row of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)){
  const cells=[...row[1].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/g)];
  if(cells.length===1&&/No results found/i.test(decodeHtml(cells[0][2])))continue;
  if(cells.length<5)throw Error('Investing: columnas históricas cambiadas');
  const stamp=Number(cells[0][1].match(/data-real-value=["'](\d+)["']/)?.[1]);
  if(!Number.isSafeInteger(stamp)||stamp<=0)throw Error('Investing: fecha numérica no válida');
  const date=checkedDate(new Date(stamp*1000).toISOString().slice(0,10));
  const visible=decodeHtml(cells[0][2].replace(/<[^>]*>/g,'')).trim().match(/^(\w{3}) (\d{1,2}), (\d{4})$/);
  const month=visible?months.indexOf(visible[1]):-1;
  if(!visible||month<0||date!==visible[3]+'-'+String(month+1).padStart(2,'0')+'-'+visible[2].padStart(2,'0'))throw Error('Investing: las fechas visible y numérica no coinciden');
  if(date<from||date>to)throw Error('Investing: la respuesta no respeta el intervalo solicitado');
  const raw=cells[1][1].match(/data-real-value=["']([\d.]+)["']/)?.[1];
  if(!raw)throw Error('Investing: falta el VL numérico publicado');
  rows.push({date,price:checkedPrice(Number(raw))});
 }
 return uniquePoints(rows);
}
async function investingHistoryWindow(identity:any,from:string,to:string){
 const format=(s:string)=>s.slice(5,7)+'/'+s.slice(8,10)+'/'+s.slice(0,4);
 const response=await publicResponse('https://www.investing.com/instruments/HistoricalDataAjax',{
  method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Referer:identity.url,'X-Requested-With':'XMLHttpRequest'},
  body:new URLSearchParams({curr_id:identity.id,smlID:identity.sml,header:'Polar Capital Smart Energy R EUR Acc Historical Data',
   st_date:format(from),end_date:format(to),interval_sec:'Daily',sort_col:'date',sort_ord:'DESC',action:'historical_data'}).toString()});
 return parseInvestingHistory(await response.text(),from,to);
}
const SMART_MS_URL='https://www.marketscreener.com/quote/fund/POLAR-CAPITAL-SMART-ENERG-197153219/';
function smartMsIdentity(page:string,isin:string,currency:string){
 const title=decodeHtml(page.match(/<title>([\s\S]*?)<\/title>/)?.[1]||'');
 const native=page.match(/<span[^>]*data-field=["']last["'][^>]*>[\s\S]{0,160}?<\/span>\s*<sup><span[^>]*>([A-Z]{3})<\/span><\/sup>/)?.[1];
 if(isin!=='IE0006TUI4G7'||currency!=='EUR'||!title.includes(isin)||native!==currency)throw Error('MarketScreener: ficha exacta de Smart Energy EUR no validada');
 return {code:'197153219',isin,currency,url:SMART_MS_URL};
}
async function smartMsWindow(identity:any,end:string){
 const data=await publicJson('https://www.marketscreener.com/api/quotes/historical/'+identity.code,{
  method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Referer:identity.url},body:new URLSearchParams({dateSearch:end}).toString()});
 const rows=msPoints(data);
 if(rows.some(x=>x.date>end))throw Error('MarketScreener: fecha posterior a la solicitada');
 return rows;
}
async function verifiedSmartMsHistory(isin:string,currency:string,earliest:string,previous:any,db:any){
 const identity=smartMsIdentity(await(await publicResponse(SMART_MS_URL)).text(),isin,currency),floor='2021-09-30';
 const anchors=await db(`fund_navs?isin=eq.${isin}&select=nav_date,nav&order=nav_date.desc&limit=30`);
 if(!Array.isArray(anchors)||anchors.length<3)throw Error('MarketScreener: faltan tres VL guardados para contrastar la clase');
 let remaining=[...new Set(anchors.map((x:any)=>checkedDate(x.nav_date)))].sort().reverse() as string[];
 const matched=new Set<string>();
 for(let attempt=0;remaining.length&&attempt<3&&matched.size<3;attempt++){
  const end=remaining[0],recent=await smartMsWindow(identity,end),byDate=new Map(recent.map(x=>[x.date,x.price]));
  remaining=remaining.filter(x=>recent.length?x<recent[0].date:x<end);
  for(const anchor of anchors){const price=byDate.get(anchor.nav_date);if(price==null)continue;
   if(Math.abs(price/checkedPrice(anchor.nav)-1)>0.001)throw Error('MarketScreener: el VL no coincide con la clase guardada en la misma fecha');matched.add(anchor.nav_date);
  }
 }
 if(matched.size<3)throw Error('MarketScreener: faltan tres fechas comunes para contrastar la serie');
 const before=shiftDay(earliest,-1),to=previous.next_to&&previous.next_to<before?previous.next_to:before;
 if(to<floor)throw Error('MarketScreener: no queda un intervalo anterior para comprobar');
 let cursor=to;const collected:PublicPoint[]=[];
 // Four bounded responses per job. Continue before the actual oldest row,
 // never jump a calendar chunk on an assumed number of daily prices.
 for(let i=0;i<4&&cursor>=floor;i++){
  const rows=await smartMsWindow(identity,cursor);
  if(!rows.length){cursor=shiftDay(floor,-1);break}
  collected.push(...rows.filter(x=>x.date>=floor&&x.date<=to));
  cursor=shiftDay(rows[0].date,-1);
 }
 const rows=uniquePoints(collected),first=rows[0]?.date||earliest,reached=cursor<floor,complete=reached&&first<=shiftDay(floor,14);
 const history={...previous,version:1,alternative_source:'smart-ms',source:'MarketScreener · VL histórico',
  status:reached?(complete?'available':'unavailable'):'pending',first_date:first,requested_floor:floor,next_to:reached?null:cursor,
  checked_at:new Date().toISOString(),error:reached&&!complete?'MarketScreener: no alcanza el inicio documentado; histórico incompleto':null};
 return {series:{source:history.source,url:identity.url,currency,rows} as PublicSeries,history};
}
async function verifiedSmartHistory(isin:string,currency:string,earliest:string,previous:any,db:any){
 if(previous.alternative_source==='smart-ms')return await verifiedSmartMsHistory(isin,currency,earliest,previous,db);
 const identity=investingSmartIdentity(await(await publicResponse(SMART_ENERGY_HISTORY_URL)).text(),isin,currency);
 const floor='2021-09-30',before=shiftDay(earliest,-1);
 const to=previous.alternative_source==='investing'&&previous.next_to&&previous.next_to<before?previous.next_to:before;
 if(to<floor)throw Error('Investing: no queda un intervalo anterior para comprobar');
 const from=shiftDay(to,-179)>floor?shiftDay(to,-179):floor;
 const anchors=await db(`fund_navs?isin=eq.${isin}&select=nav_date,nav&order=nav_date.desc&limit=30`);
 if(!Array.isArray(anchors)||anchors.length<3)throw Error('Investing: faltan tres VL guardados para contrastar la clase');
 let remaining=[...new Set(anchors.map((x:any)=>checkedDate(x.nav_date)))].sort().reverse() as string[];
 const matched=new Set<string>();
 for(let attempt=0;remaining.length&&attempt<3&&matched.size<3;attempt++){
  const end=remaining[0],lower=shiftDay(end,-179),group=remaining.filter(x=>x>=lower);
  remaining=remaining.filter(x=>x<lower);
  const recent=await investingHistoryWindow(identity,group.at(-1)!,end),byDate=new Map(recent.map(x=>[x.date,x.price]));
  for(const anchor of anchors){const price=byDate.get(anchor.nav_date);if(price==null)continue;
   if(Math.abs(price/checkedPrice(anchor.nav)-1)>0.001)throw Error('Investing: el VL no coincide con la clase guardada en la misma fecha');matched.add(anchor.nav_date);
  }
 }
 if(matched.size<3)throw Error('Investing: faltan tres fechas comunes para contrastar la serie');
 const rows=await investingHistoryWindow(identity,from,to),first=rows[0]?.date||earliest;
 if(!rows.length)return {series:{source:'Investing.com · VL histórico',url:identity.url,currency,rows} as PublicSeries,
  history:{...previous,version:1,status:'pending',alternative_source:'smart-ms',first_date:earliest,requested_floor:floor,
   next_to:to,checked_at:new Date().toISOString(),error:null}};
 const next=shiftDay(rows[0]?.date||from,-1),reached=next<floor,complete=reached&&first<=shiftDay(floor,14);
 const history={...previous,version:1,alternative_source:'investing',investing_id:identity.id,source:'Investing.com · VL histórico',
  status:reached?(complete?'available':'unavailable'):'pending',first_date:first,requested_floor:floor,next_to:reached?null:next,
  checked_at:new Date().toISOString(),error:reached&&!complete?'Investing: no alcanza el inicio documentado; histórico incompleto':null};
 return {series:{source:history.source,url:identity.url,currency,rows} as PublicSeries,history};
}
const VERIFIED_PUBLIC_HISTORY:Record<string,{symbol:string,currency:string}>={
 'ES0165265002':{symbol:'0P0001MRGW.F',currency:'EUR'}
};
// Exact share classes, independently checked on the manager's fund pages.
const DOCUMENTED_CLASS_START:Record<string,string>={
 // VanEck: https://www.vaneck.com/se/en/investments/semiconductor-etf/overview/
 // Class inception is a lower bound, not proof of the Tradegate listing date.
 'IE00BMC38736':'2020-12-01',
 'IE0006TUI4G7':'2021-09-30',
 'ES0165265002':'2021-06-17',
 'LU1223083087':'2016-06-29',
 'LU0270816068':'2008-01-18'
};
async function discoverYahooFundIdentity(isin:string,currency:string){
 if(VERIFIED_PUBLIC_HISTORY[isin])return VERIFIED_PUBLIC_HISTORY[isin];
 let data:any=null,lastError:any;
 for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
  try{const u=new URL('https://'+host+'/v1/finance/search');u.searchParams.set('q',isin);u.searchParams.set('quotesCount','10');u.searchParams.set('newsCount','0');data=await publicJson(u.href);break}catch(error){lastError=error}
 }
 if(!data)throw lastError||Error('Yahoo: búsqueda por ISIN no disponible');
 const quotes=(data.quotes||[]).filter((x:any)=>x.quoteType==='MUTUALFUND'&&typeof x.symbol==='string');
 const unique=[...new Map(quotes.map((x:any)=>[x.symbol,x])).values()] as any[];
 if(unique.length!==1)throw Error('Yahoo: la búsqueda por ISIN no devolvió una clase única; no se elige por parecido del nombre');
 const q=unique[0];if(q.isin&&q.isin!==isin)throw Error('Yahoo: ISIN distinto en la búsqueda');
 // This is a candidate only. verifiedYahooHistory still requires currency/type,
 // three matching NAV dates and daily coverage. Nothing is stored from search alone.
 return {symbol:q.symbol,currency};
}
function yahooDailyWindows(floor:string,end:string){
 const first=Date.parse(floor+'T00:00:00Z')/1000,last=Date.parse(end+'T00:00:00Z')/1000;
 if(!Number.isFinite(first)||!Number.isFinite(last)||last<=first)throw Error('Yahoo: intervalo no válido');
 const windows:{from:number,to:number}[]=[];
 for(let from=first;from<last;from+=365*86400)windows.push({from,to:Math.min(last,from+365*86400)});
 return windows;
}
function parseYahooDailyResponse(data:any,symbol:string,currency:string,window:{from:number,to:number}){
 const result=data.chart?.result?.[0],meta=result?.meta;
 if(meta?.dataGranularity!=='1d')throw Error('Yahoo: frecuencia recibida '+String(meta?.dataGranularity||'sin indicar')+'; se exigen cotizaciones diarias');
 if(data.chart?.error||!meta||meta.symbol!==symbol||meta.currency!==currency||meta.instrumentType!=='MUTUALFUND')throw Error('Yahoo: identidad, clase o divisa no válida');
 const stamps=result.timestamp,quotes=result.indicators?.quote?.[0]?.close;
 if(!Array.isArray(stamps)||!Array.isArray(quotes)||stamps.length!==quotes.length)throw Error('Yahoo: serie no válida');
 const points:PublicPoint[]=[];
 for(let i=0;i<stamps.length;i++){
  if(quotes[i]==null)continue;
  if(!Number.isFinite(stamps[i]))throw Error('Yahoo: fecha no numérica');
  if(stamps[i]<window.from||stamps[i]>=window.to)continue;
  const date=checkedDate(new Date(stamps[i]*1000).toISOString().slice(0,10));
  points.push({date,price:checkedPrice(quotes[i])});
 }
 if(!points.length&&window.to-window.from>14*86400)throw Error('Yahoo: intervalo sin cotizaciones diarias '+new Date(window.from*1000).toISOString().slice(0,10));
 return points;
}
async function verifiedYahooHistory(isin:string,currency:string,earliest:string,floor:string,db:any,includeOverlap=false){
 const identity=await discoverYahooFundIdentity(isin,currency);if(!identity||identity.currency!==currency)throw Error('Sin serie pública alternativa verificada para esta clase');
 // range=max can trigger server-side aggregation even with interval=1d.
 // Explicit bounded periods are required; never treat monthly points as daily NAVs.
 const windows=yahooDailyWindows(floor,shiftDay(madridToday(),1));
 const chunks:PublicPoint[][]=new Array(windows.length);let cursor=0;
 const deadline=Date.now()+60000;
 async function worker(){
  while(cursor<windows.length){
   const index=cursor++,window=windows[index];let lastError:any,loaded=false;
   for(const host of ['query1.finance.yahoo.com','query2.finance.yahoo.com']){
    if(Date.now()>deadline)throw Error('Yahoo: recuperación interrumpida por tiempo máximo; no se guardó una serie parcial');
    try{
     const u=new URL('https://'+host+'/v8/finance/chart/'+encodeURIComponent(identity.symbol));
     u.searchParams.set('period1',String(window.from));u.searchParams.set('period2',String(window.to));
     u.searchParams.set('interval','1d');u.searchParams.set('events','history');
     chunks[index]=parseYahooDailyResponse(await publicJson(u.href),identity.symbol,currency,window);loaded=true;break;
    }catch(error){lastError=error}
   }
   if(!loaded)throw lastError||Error('Yahoo no respondió');
  }
 }
 await Promise.all(Array.from({length:Math.min(2,windows.length)},()=>worker()));
 const points=chunks.flat();
 const rows=uniquePoints(points),byDate=new Map(rows.map(x=>[x.date,x.price]));
 const anchors=await db(`fund_navs?isin=eq.${isin}&select=nav_date,nav&order=nav_date.desc&limit=30`);
 let matches=0;
 for(const row of anchors){const price=byDate.get(row.nav_date);if(price==null)continue;
  if(Math.abs(price/checkedPrice(row.nav)-1)>0.001)throw Error('Yahoo: el VL no coincide con la clase guardada en la misma fecha');matches++;
 }
 if(matches<3)throw Error('Yahoo: faltan tres fechas comunes para contrastar la serie');
 const older=includeOverlap?rows:rows.filter(x=>x.date<earliest);
 if(!older.length)throw Error('Yahoo: no añadió cotizaciones anteriores');
 const first=older[0].date;
 if(first>shiftDay(floor,14))throw Error('Yahoo: la serie no alcanza el inicio documentado de la clase; primera fecha '+first);
 return {source:'Yahoo Finance · VL histórico',url:'https://finance.yahoo.com/quote/'+identity.symbol+'/history/',currency,rows:older,meta:{yahoo_history_symbol:identity.symbol}};
}
async function persistSeparateHistory(ctx:any,past:PublicSeries,coverage:any,sourceState:any,db:any){
 // Each row retains its actual provider; the recent Bankinter rows are not relabelled.
 const previous=sourceState.metadata||{};
 await db('rpc/store_public_series_v1',{method:'POST',body:JSON.stringify({
  p_key:ctx.key,p_owner:ctx.owner,p_isin:ctx.isin,p_symbol:ctx.symbol,p_currency:ctx.currency,
  p_source:past.source,p_rows:past.rows,p_replace:false,
  p_state:{status:sourceState.status||'ok',source_name:sourceState.source_name||null,error:sourceState.error||null,
   initialized:!!sourceState.initialized,cursor_date:sourceState.cursor_date||null,
   metadata:{...previous,history_v1:coverage},diagnostics:sourceState.diagnostics||[],
   last_success_at:sourceState.last_success_at||null,fallback_at:sourceState.fallback_at||null}
 })});
}

// History coverage is independent of portfolio dates. Never infer launch from first stored NAV.
function providerInception(id:any){
 const value=id.InceptionDate;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}/.test(value))return null;
 try{return checkedDate(value)}catch{return null}
}
function historyPlan(previous:any,endDay:string,earliest:string|null,source:string,inception:string|null){
 const floor=inception||'1900-01-01';
 const next=previous?.next_to||(earliest?shiftDay(earliest,-1):endDay);
 if(previous?.status==='available'||next<floor)return null;
 const span=source==='guinness'?6:source==='tradegate'?29:3652;
 return {from:shiftDay(next,-span)<floor?floor:shiftDay(next,-span),to:next,floor};
}
function historyProgress(previous:any,plan:any,rows:PublicPoint[],source:string,whole:boolean){
 const ordered=uniquePoints(rows),first=ordered[0]?.date||previous?.first_date||null;
 // If a provider caps the result, continue before its FIRST returned date, not the requested start.
 const next=whole?null:shiftDay(ordered[0]?.date||plan.from,-1);
 const finished=whole||(next!==null&&next<plan.floor);
 const firstKnown=previous?.first_date&&first?(previous.first_date<first?previous.first_date:first):first;
 const coverageMissing=finished&&(!firstKnown||!whole&&plan.floor>'1900-01-01'&&firstKnown>shiftDay(plan.floor,14));
 return {version:1,status:coverageMissing?'unavailable':finished?'available':'pending',next_to:finished?null:next,
  first_date:previous?.first_date&&first?(previous.first_date<first?previous.first_date:first):first,
  requested_floor:plan.floor,source,checked_at:new Date().toISOString(),error:coverageMissing?'La fuente no devolvió datos hasta el inicio documentado; no se confirma el histórico completo':null};
}
const HISTORY_REQUIRED_FROM:Record<string,string>={'ES0114868039':'2000-01-01'};
async function auditFundHistoryCoverage(isin:string,history:any,currentRows:PublicPoint[],db:any,replace=false){
 const floor=HISTORY_REQUIRED_FROM[isin]||null;
 if(floor)history={...history,requested_floor:floor,required_from:floor};
 if(history.coverage_audit?.version===2&&history.coverage_audit.status==='checked'&&!history.repair_gap&&(!floor||history.coverage_audit.required_from===floor))return history;
 const dates=new Set<string>();let finished=replace;
 for(let offset=0;!replace&&offset<50000;offset+=1000){
  const batch=await db(`fund_navs?isin=eq.${isin}&select=nav_date&order=nav_date.asc&limit=1000&offset=${offset}${floor?'&nav_date=gte.'+floor:''}`);
  if(!Array.isArray(batch))throw Error('No se pudo comprobar la continuidad del histórico');
  for(const row of batch){const date=checkedDate(row.nav_date);if(!floor||date>=floor)dates.add(date)}
  if(batch.length<1000){finished=true;break}
 }
 if(!finished)throw Error('El histórico supera el límite de la comprobación de continuidad');
 for(const row of currentRows){const date=checkedDate(row.date);if(!floor||date>=floor)dates.add(date)}
 const ordered=[...dates].sort(),checked_at=new Date().toISOString();
 const unavailable=(history.unavailable_intervals||[]).filter((x:any)=>Date.parse(checked_at)-Date.parse(x.checked_at)<30*86400000);
 const unresolved:any[]=[];
 if(!ordered.length)throw Error('No hay cotizaciones para comprobar el histórico');
 for(let i=1;i<ordered.length;i++)if(Date.parse(ordered[i])-Date.parse(ordered[i-1])>14*86400000){
  const gapFrom=shiftDay(ordered[i-1],1),gapTo=shiftDay(ordered[i],-1);
  let remaining=[{from:gapFrom,to:gapTo}];
  for(const known of unavailable){
   remaining=remaining.flatMap(part=>known.to<part.from||known.from>part.to?[part]:[
    ...(known.from>part.from?[{from:part.from,to:shiftDay(known.from,-1)}]:[]),
    ...(known.to<part.to?[{from:shiftDay(known.to,1),to:part.to}]:[])]);
  }
  if(remaining.length!==1||remaining[0].from!==gapFrom||remaining[0].to!==gapTo)unresolved.push({from:gapFrom,to:gapTo});
  if(!remaining.length)continue;
  const {from,to}=remaining[0];
  return {...history,status:'pending',alternative_source:'ft',next_to:to,repair_gap:{from,to,next_to:to},error:null,
   unavailable_intervals:unavailable,coverage_audit:{version:2,required_from:floor,status:'gap',from,to,date_count:ordered.length,checked_at}};
 }
 if(unresolved.length)return {...history,status:'unavailable',repair_gap:null,next_to:null,unavailable_intervals:unavailable,
  error:'La fuente FT no devuelve cotizaciones entre '+unresolved.map(x=>x.from+' y '+x.to).join('; ')+'. Se conservan los precios disponibles; histórico incompleto.',
  coverage_audit:{version:2,required_from:floor,status:'source_gaps',gaps:unresolved,date_count:ordered.length,checked_at}};
 return {...history,status:'available',error:null,next_to:null,repair_gap:null,unavailable_intervals:[],coverage_audit:{version:2,required_from:floor,status:'checked',max_gap_days:14,date_count:ordered.length,first_date:ordered[0],last_date:ordered.at(-1),checked_at}};
}
// A fresh fund may have only a single VDOS price. Scan the provider from
// the most recent date backwards, independently of the first local NAV.
async function scanInitialHistory(ctx:any,series:PublicSeries,state:any,db:any){
 const {isin,currency,endDay}=ctx,prev=state.metadata?.history_v1||{};
 const url='https://markets.ft.com/data/funds/tearsheet/historical?s='+encodeURIComponent(isin+':'+currency);
 const id=ftHistoryIdentity(await(await publicResponse(url)).text(),isin,currency);
 if(prev.scan_symbol&&prev.scan_symbol!==id.symbol)throw Error('FT: cambio de identificador durante la recuperación');
 const floor=HISTORY_REQUIRED_FROM[isin]||DOCUMENTED_CLASS_START[isin]||id.inception||state.metadata?.history_inception||series.meta?.history_inception;
 if(!floor||floor==='1900-01-01')throw Error('FT: falta la fecha de inicio de la clase');
 checkedDate(floor);
 let to=prev.scan_to||endDay;
 const source='Financial Times / Morningstar · VL histórico';
 const history:any={...prev,version:1,scan_symbol:id.symbol,scan_to:to,requested_floor:floor,
  status:'pending',alternative_source:'ft',source,coverage_audit:null,error:null,scan_failures:0};
 for(let i=0;i<4&&to>=floor;i++){
  const from=[floor,shiftDay(to,-364)].sort().at(-1)!;
  // The provider can omit isolated dates. Repeat with split boundaries.
  const full=await ftHistoryWindow(id,from,to);
  const mid=shiftDay(from,Math.floor((Date.parse(to)-Date.parse(from))/172800000));
  const parts=await Promise.all([ftHistoryWindow(id,from,mid),mid<to?ftHistoryWindow(id,shiftDay(mid,1),to):Promise.resolve([])]);
  const rows=uniquePoints([...full,...parts.flat()]);
  const path='fund_navs?isin=eq.'+isin+'&select=nav_date,nav,currency&nav_date=gte.'+from+'&nav_date=lte.'+to+'&order=nav_date.asc&limit=1000';
  const stored=await db(path);
  const known=new Map<string,number>();
  for(const a of stored){checkCurrency(a.currency,currency);known.set(a.nav_date,checkedPrice(a.nav))}
  for(const r of series.rows)known.set(r.date,r.price);
  const missing=rows.filter(r=>!known.has(r.date));
  if(!prev.scan_symbol&&i===0){
   const common=rows.filter(r=>known.has(r.date));
   if(!rows.length||(!common.length&&!(series.source.startsWith("VDOS")&&rows.at(-1)!.date<endDay&&rows.at(-1)!.date>=shiftDay(endDay,-7)))||common.some(r=>Math.abs(r.price-known.get(r.date)!)>Math.max(0.005001,r.price*0.001)))
    throw Error('FT: sin coincidencia con el VL de alta');
  }
  if(missing.length)await persistSeparateHistory(ctx,{source,url,currency,rows:missing},history,state,db);
  const actual=new Map<string,number>();
  for(const a of await db(path)){checkCurrency(a.currency,currency);actual.set(a.nav_date,checkedPrice(a.nav))}
  if(missing.some(r=>!actual.has(r.date)||Math.abs(actual.get(r.date)!-r.price)>0.0000001))
   throw Error('FT: tramo no confirmado en la base de datos');
  to=shiftDay(from,-1);
  history.scan_to=to;history.next_to=to;
 }
 if(to>=floor)return {series,history};
 const first=(await db('fund_navs?isin=eq.'+isin+'&select=nav_date&order=nav_date.asc&limit=1'))[0]?.nav_date;
 history.first_date=[first,series.rows[0]?.date].filter(Boolean).sort()[0];
 // A second daily feed may have individual dates absent from FT.
 let secondary:PublicSeries|null=null;
 try{
  secondary=await verifiedYahooHistory(isin,currency,history.first_date,floor,db,true);
 }catch(error){history.secondary_notice=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,130)}
 if(secondary){
  const known=new Set(series.rows.map(r=>r.date));
  for(let offset=0;offset<50000;offset+=1000){
   const page=await db('fund_navs?isin=eq.'+isin+'&select=nav_date&order=nav_date.asc&limit=1000&offset='+offset);
   for(const a of page)known.add(a.nav_date);
   if(page.length<1000)break;
   if(offset===49000)throw Error('Demasiadas fechas para comparar');
  }
  secondary.rows=secondary.rows.filter(r=>!known.has(r.date));
  if(secondary.rows.length){
   await persistSeparateHistory(ctx,secondary,history,state,db);
   for(let i=0;i<secondary.rows.length;i+=40){
    const part=secondary.rows.slice(i,i+40);
    const confirmed=await db('fund_navs?isin=eq.'+isin+'&select=nav_date,nav,currency&nav_date=in.('+part.map(r=>r.date).join(',')+')');
    if(part.some(r=>!confirmed.some((a:any)=>a.nav_date===r.date&&a.currency===currency&&Math.abs(Number(a.nav)-r.price)<1e-7)))throw Error('Yahoo: tramo no confirmado');
   }
   history.first_date=[history.first_date,secondary.rows[0].date].sort()[0];
  }
  history.secondary_dates=secondary.rows.length;
 }
 history.scan_to=null;history.next_to=null;history.checked_at=new Date().toISOString();
 if(!history.first_date||history.first_date>shiftDay(floor,14)){
  history.status='unavailable';history.error='FT: no se alcanza el inicio documentado';history.alternative_source='yahoo';
 }else history.status='available';
 return {series,history};
}
async function extendPublicHistory(ctx:any,currentSeries:PublicSeries,sourceState:any,db:any){
 const result=await extendPublicHistoryCore(ctx,currentSeries,sourceState,db);
 if(!ctx.symbol&&ctx.isin!=='IE00B3VXGD32'&&result.history?.status==='available')
  return {...result,history:await auditFundHistoryCoverage(ctx.isin,result.history,result.series.rows,db,result.series.replace===true)};
 return result;
}
async function extendPublicHistoryCore(ctx:any,currentSeries:PublicSeries,sourceState:any,db:any){
 const {isin,symbol,currency,fund,target,listings,listing,endDay}=ctx;
 if(isin==='IE00B3VXGD32')return {series:currentSeries,history:{...(sourceState.metadata?.history_v1||{}),status:'excluded',next_to:null,error:null}};
 let previous=sourceState.metadata?.history_v1||{};
 const documentedFloor=HISTORY_REQUIRED_FROM[isin]||DOCUMENTED_CLASS_START[isin]||sourceState.metadata?.history_inception||currentSeries.meta?.history_inception||null;
 const initialAlternative=(!sourceState.initialized||currentSeries.meta?.fresh_scan)&&/^(Financial Times|VDOS)/.test(currentSeries.source);
 if(!symbol&&isin!=='IE0006TUI4G7'&&(previous.scan_to||initialAlternative&&!previous.status)){
  try{return await scanInitialHistory(ctx,currentSeries,sourceState,db)}
  catch(e){
   const failures=(previous.scan_failures||0)+1;
   if(failures<3)return {series:currentSeries,history:{...previous,version:1,status:'pending',scan_to:previous.scan_to||endDay,scan_failures:failures,error:String(e).slice(0,160)}};
   previous={...previous,scan_to:null,status:'unavailable',alternative_source:'yahoo',requested_floor:documentedFloor||previous.requested_floor, fallback_reason:String(e).slice(0,160)};
   if(!previous.requested_floor)return {series:currentSeries,history:{...previous,error:'Sin inicio verificado para recuperar el histórico'}};
  }
 }
 if(!symbol&&(previous.repair_gap||previous.coverage_audit?.status==='source_gaps')){
  // Re-read the stored dates first: previous annual downloads may already have
  // filled the gap, leaving only a weekend at the lower window boundary.
  previous=await auditFundHistoryCoverage(isin,{...previous,status:'available',coverage_audit:null,
   ...(ctx.retryHistory?{unavailable_intervals:[]}: {})},currentSeries.rows,db);
  if(!previous.repair_gap)return {series:currentSeries,history:previous};
  const oldest=(await db(`fund_navs?isin=eq.${isin}&select=nav_date&order=nav_date.asc&limit=1`))[0]?.nav_date;
  try{
   if(!oldest)throw Error('Falta la primera cotización para reparar el histórico');
   const result=await verifiedFtHistory(isin,currency,oldest,documentedFloor||previous.requested_floor,previous,db);
   await persistSeparateHistory(ctx,result.series,result.history,sourceState,db);
   return {series:currentSeries,history:result.history};
  }catch(error){return {series:currentSeries,history:{...previous,status:'unavailable',error:String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,250),checked_at:new Date().toISOString()}}}
 }
 if(previous.status==='available'&&!documentedFloor)return {series:currentSeries,history:previous};
 const oldest=(await db(symbol?`listing_prices?provider_symbol=eq.${encodeURIComponent(symbol)}&select=price_date&order=price_date.asc&limit=1`:`fund_navs?isin=eq.${isin}&select=nav_date&order=nav_date.asc&limit=1`))[0];
 const earliest=[oldest?.price_date||oldest?.nav_date,currentSeries.rows[0]?.date].filter(Boolean).sort()[0]||null;
 previous={...previous,first_date:previous.first_date||earliest};
 const meta={...(sourceState.metadata||{}),...(currentSeries.meta||{}),...(documentedFloor?{history_inception:documentedFloor}:{})};
 if(previous.status==='available'){
  const acceptedInitialGap=symbol.startsWith('TRADEGATE:')&&previous.coverage_basis==='initial_gap_tolerance'&&
   earliest&&previous.first_date===earliest&&previous.requested_floor===documentedFloor&&
   earliest>documentedFloor&&earliest<=shiftDay(documentedFloor,21)&&
   previous.initial_gap_from===documentedFloor&&previous.initial_gap_to===shiftDay(earliest,-1);
  if(acceptedInitialGap)return {series:currentSeries,history:previous};
  if(earliest&&earliest<=shiftDay(documentedFloor,14))return {series:currentSeries,history:{...previous,first_date:earliest}};
  previous={...previous,status:'unavailable'};
 }
 const kutxa=target.institutions.includes('KUTXABANK')||/KUTXABANK/i.test(fund.manager||''),csv=/chiquier/i.test((fund.manager||'')+' '+(fund.name||''));
 const kind=/GUINNESS/i.test((fund.manager||'')+' '+(fund.name||''))?'guinness':symbol.startsWith('TRADEGATE:')?'tradegate':'bulk';
 if(isin==='IE0006TUI4G7'&&!symbol&&earliest&&(previous.status==='unavailable'||previous.alternative_source==='investing'||previous.alternative_source==='smart-ms')){
  try{
   const result=await verifiedSmartHistory(isin,currency,earliest,previous,db);
   await persistSeparateHistory(ctx,result.series,result.history,sourceState,db);
   return {series:currentSeries,history:result.history};
  }catch(error){
   const detail=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220);
   if(previous.alternative_source!=='smart-ms')return {series:currentSeries,history:{...previous,version:1,status:'pending',
    alternative_source:'smart-ms',next_to:previous.next_to||shiftDay(earliest,-1),first_date:earliest,
    fallback_reason:detail,error:null,checked_at:new Date().toISOString()}};
   return {series:currentSeries,history:{...previous,version:1,status:'unavailable',alternative_source:'smart-ms',error:detail,checked_at:new Date().toISOString()}}}
 }
 if(!symbol&&isin!=='IE00B3VXGD32'&&earliest&&(previous.alternative_source==='ft'||previous.status==='unavailable'&&!previous.alternative_source&&!VERIFIED_PUBLIC_HISTORY[isin])){
  try{
   const result=await verifiedFtHistory(isin,currency,earliest,meta.history_inception,previous,db);
   await persistSeparateHistory(ctx,result.series,result.history,sourceState,db);
   if(result.history.status==='unavailable')return {series:currentSeries,history:{...result.history,status:'pending',alternative_source:'yahoo',next_to:shiftDay((result.history.first_date||earliest),-1),fallback_reason:result.history.error,error:null}};
   return {series:currentSeries,history:result.history};
  }catch(error){
   const detail=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220);
   const floor=meta.history_inception||previous.requested_floor;
   return {series:currentSeries,history:{...previous,version:1,status:floor&&floor!=='1900-01-01'?'pending':'unavailable',alternative_source:'yahoo',
    next_to:shiftDay(earliest,-1),fallback_reason:detail,error:floor&&floor!=='1900-01-01'?null:detail,checked_at:new Date().toISOString()}}}
 }
 if((VERIFIED_PUBLIC_HISTORY[isin]||previous.alternative_source==='yahoo')&&earliest&&(meta.history_inception||previous.requested_floor&&previous.requested_floor!=='1900-01-01')){
  try{
   const past=await verifiedYahooHistory(isin,currency,earliest,meta.history_inception||previous.requested_floor,db);
   const history={...previous,version:1,alternative_source:'yahoo',status:'available',next_to:null,first_date:past.rows[0].date,requested_floor:meta.history_inception||previous.requested_floor,source:past.source,yahoo_symbol:past.meta?.yahoo_history_symbol||null,checked_at:new Date().toISOString(),error:null};
   await persistSeparateHistory(ctx,past,history,sourceState,db);
   return {series:currentSeries,history};
  }catch(error){return {series:currentSeries,history:{...previous,version:1,status:'unavailable',next_to:shiftDay(earliest,-1),requested_floor:meta.history_inception,error:String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220),checked_at:new Date().toISOString()}}}
 }
 const plan=historyPlan(previous,endDay,earliest,kind,meta.history_inception||null);
 if(!plan)return {series:currentSeries,history:{...previous,version:1,status:'available',next_to:null,error:null}};
 try{
  let whole=kutxa||csv;
  async function fetchPast(){
   let past:PublicSeries;
  if(kutxa){past=await kutxaSeries(isin,currency,'1900-01-01',false);whole=true}
  else if(csv){const data=await fetchOfficialCsvSeries(isin);if(!data.ok)throw Error(data.reason||'Gestora sin histórico');checkCurrency(data.currency!,currency);past={source:data.source!,url:data.sourceUrl!,currency,rows:data.rows};whole=true}
  else if(kind==='guinness')past=await guinnessSeries(isin,currency,plan.from,plan.to,meta);
  else if(kind==='tradegate')past=await tradegateSeries(isin,currency,plan.from,plan.to,meta);
  else if(symbol.endsWith('.XETRA'))past=await xetraSeries(isin,currency,symbol,plan.from,plan.to);
  else if(isin==='ES0113900J37'&&symbol==='SAN.MC')past=await santanderSeries(isin,currency,plan.from,plan.to);
  else if(!symbol&&target.institutions.some((x:string)=>['BANKINTER','MYINVESTOR'].includes(x)))past=await bankSeries(isin,currency,plan.from,plan.to);
  else throw Error('Esta fuente no permite recuperar el histórico anterior con el conector disponible');
  return past;
  }
  const historyStartedAt=Date.now();let past:PublicSeries;
  if(previous.retry_days===365&&shiftDay(plan.to,-365)>plan.from)plan.from=shiftDay(plan.to,-365);
  try{past=await fetchPast()}catch(error){
   if(whole||shiftDay(plan.to,-365)<=plan.from||Date.now()-historyStartedAt>25000)throw error;
   plan.from=shiftDay(plan.to,-365)>plan.floor?shiftDay(plan.to,-365):plan.floor;
   past=await fetchPast();
  }
  const ordered=uniquePoints(past.rows);
  if(!whole&&ordered.some(x=>x.date<plan.from||x.date>plan.to))throw Error('La fuente no respetó el intervalo histórico');
  if(past.source!==currentSeries.source)throw Error('El histórico anterior utiliza una fuente diferente');
  const inception=past.meta?.history_inception||meta.history_inception;
  if(inception)plan.floor=inception;
  const history=historyProgress(previous,plan,ordered,past.source,whole);
  if(history.status==='unavailable'&&!symbol)return {series:{...currentSeries,rows:uniquePoints([...ordered,...currentSeries.rows])},history:{...history,status:'pending',alternative_source:isin==='IE0006TUI4G7'?'investing':'ft',fallback_reason:history.error,error:null}};
  return {series:{...currentSeries,rows:uniquePoints([...ordered,...currentSeries.rows]),meta:{...currentSeries.meta,...past.meta},replace:currentSeries.replace||past.replace},history};
 }catch(error){
  const detail=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,220);
  const empty=error as {code?:string,providerRows?:number};
  if(kind==='tradegate'&&empty.code==='TRADEGATE_EMPTY_INTERVAL'&&empty.providerRows===0&&
     plan.floor!=='1900-01-01'&&plan.from===plan.floor&&earliest&&
     plan.to===shiftDay(earliest,-1)&&earliest>plan.floor&&earliest<=shiftDay(plan.floor,21)){
   return {series:currentSeries,history:{version:1,status:'available',
    coverage_basis:'initial_gap_tolerance',initial_gap_days:Math.round((Date.parse(earliest)-Date.parse(plan.floor))/86400000),
    first_date:earliest,requested_floor:plan.floor,next_to:null,
    initial_gap_from:plan.from,initial_gap_to:plan.to,
    coverage_note:'Disponible con margen inicial de hasta 21 días naturales. Se conserva la primera fecha real y no se rellenan precios.',
    source:currentSeries.source,error:null,checked_at:new Date().toISOString()}};
  }
  const alternative=!symbol&&isin!=='IE00B3VXGD32';
  return {series:currentSeries,history:{...previous,version:1,status:alternative?'pending':'unavailable',
   ...(alternative?{alternative_source:isin==='IE0006TUI4G7'?'investing':'ft',fallback_reason:detail}:{}),
   retry_days:365,next_to:plan.to,requested_floor:plan.floor,error:alternative?null:detail,checked_at:new Date().toISOString()}}}
}

async function handleResolver(req:Request){
 if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});if(req.method!=='POST')return json({ok:false,error:'METHOD_NOT_ALLOWED'},405);
 let db:any=null,lock:any=null,target:any=null,sourceState:any=null,manualFallback=false;
 try{
 const supabaseUrl=Deno.env.get('SUPABASE_URL'),publishableKey=envJsonKey('SUPABASE_PUBLISHABLE_KEYS')??Deno.env.get('SUPABASE_ANON_KEY'),secretKey=envJsonKey('SUPABASE_SECRET_KEYS')??Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
 if(!supabaseUrl||!publishableKey||!secretKey)return json({ok:false,error:'SERVER_CONFIGURATION_INCOMPLETE'},500);
 db=async(path:string,init:RequestInit={})=>{const r=await fetch(supabaseUrl+'/rest/v1/'+path,{...init,headers:{apikey:secretKey,'Content-Type':'application/json',...init.headers},signal:AbortSignal.timeout(12000)});const text=await r.text();let d:any;try{d=text?JSON.parse(text):null}catch{d=text}if(!r.ok)throw Error('DB_'+r.status+': '+JSON.stringify(d));return d};
 const auth=req.headers.get('Authorization')||'',token=auth.replace(/^Bearer\s+/i,'');const internal=req.headers.get('apikey')===secretKey||token===secretKey;if(!internal&&!/^Bearer\s+\S+/i.test(auth))return json({ok:false,error:'AUTH_REQUIRED'},401);
 let uid=null;if(!internal){const r=await fetch(supabaseUrl+'/auth/v1/user',{headers:{apikey:publishableKey,Authorization:auth},signal:AbortSignal.timeout(12000)});if(!r.ok)return json({ok:false,error:'INVALID_SESSION'},401);uid=(await r.json()).id;if(!uid)return json({ok:false,error:'INVALID_SESSION'},401)}
 const body=await req.json(),action=body.action||'public',isin=normalizeIsin(body.isin),symbol=String(body.listing_symbol||'');
 manualFallback=action==='eodhd';const diagnostics:any[]=[];
 if(action==='quota'){
 if(!internal){const owned=await db(`portfolios?user_id=eq.${uid}&active=eq.true&select=id&limit=1`);if(!owned.length)return json({ok:false,error:'PORTFOLIO_OWNER_REQUIRED'},403)}
 const q=await eodQuotaPublic();return json({ok:true,quota:q,server_revision:'HISTORICO-16'});
 }
 if(!validIsin(isin))return json({ok:false,error:'INVALID_ISIN'},400);
 if(!['public','eodhd'].includes(action))return json({ok:false,error:'INVALID_ACTION'},400);
 // Owner authorization is instrument-specific, not merely possession of any portfolio.
 const authorized=await db('rpc/market_target_v1',{method:'POST',body:JSON.stringify({p_isin:isin,p_symbol:symbol,p_user:internal?null:uid})});
 if(!authorized){
 if(action!=='public'||body.refresh_quote===true)return json({ok:false,error:'INSTRUMENT_OWNER_REQUIRED'},403);
 if(!internal){const owned=await db(`portfolios?user_id=eq.${uid}&active=eq.true&select=id&limit=1`);if(!owned.length)return json({ok:false,error:'PORTFOLIO_OWNER_REQUIRED'},403)}
 const found=await publicIdentity(isin),prior=(await db(`funds?isin=eq.${isin}&select=theme,manager&limit=1`))[0];if(!found.fund.manager&&prior?.manager)found.fund.manager=prior.manager;await db('funds?on_conflict=isin',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({...found.fund,...(!prior?{theme:'Sin clasificar'}:{}),active:true,metadata_fetched_at:new Date().toISOString()})});
 if(found.listings.length)await db('instrument_listings?on_conflict=provider_symbol',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(found.listings)});
 const quote=await initialFundQuote(isin,found,db),age=quote?Math.max(0,Math.round((Date.parse(madridToday())-Date.parse(quote.date))/86400000)):null;
 return json({ok:true,server_revision:'HISTORICO-16',isin,fund:found.fund,listings:found.listings,requires_listing:found.listings.length>0,latest_nav:quote,
  quote_status:quote?{date:quote.date,age_days:age,max_age_days:4,stale:age!==null&&age>4,source:quote.source}:null,
  diagnostics:[{source:found.fund.metadata_source,ok:true,detail:quote?'Identidad y último VL publicado disponibles para crear la posición':'Identidad localizada; todavía no hay un precio publicado disponible'}]});
 }
 target={isin,symbol,...authorized};
 const rows=await db(`funds?isin=eq.${encodeURIComponent(isin)}&select=*&limit=1`);const fund=rows[0];if(!fund)return json({ok:false,error:'INSTRUMENT_NOT_FOUND'},404);
 const listings=await db(`instrument_listings?isin=eq.${encodeURIComponent(isin)}&select=*`),listing=symbol?listings.find((x:any)=>x.provider_symbol===symbol):null;
 if(symbol&&!listing)return json({ok:false,error:'LISTING_NOT_FOUND'},400);
 const currency=listing?.currency||fund.currency;if(!validCurrency(currency))throw Error('Divisa de la posición no válida');
 const key=isin+'|'+symbol;
 sourceState=(await db(`instrument_source_state?instrument_key=eq.${encodeURIComponent(key)}&select=*&limit=1`))[0]||{};
 // Metadata-only calls from operation forms never download quotations at startup.
 async function latest(){const path=symbol?`listing_prices?provider_symbol=eq.${encodeURIComponent(symbol)}&select=price_date,price,currency,source,fetched_at&order=price_date.desc&limit=1`:`fund_navs?isin=eq.${isin}&select=nav_date,nav,currency,source,fetched_at&order=nav_date.desc&limit=1`;const r=(await db(path))[0];return r?{date:r.price_date||r.nav_date,nav:Number(r.price??r.nav),currency:r.currency,source:r.source,fetched_at:r.fetched_at}:null}
 async function result(state:any,history:any={}){const q=await latest(),age=q?Math.max(0,Math.round((Date.parse(madridToday())-Date.parse(q.date))/86400000)):null;return json({ok:true,server_revision:'HISTORICO-16',isin,fund:{...fund,provider:state.source_name||fund.data_provider},requires_listing:!symbol&&listings.some((l:any)=>l.instrument_type==='ETF'||l.instrument_type==='STOCK'),listings,selected_listing:listing,latest_nav:q,quote_status:{date:q?.date,age_days:age,max_age_days:4,stale:age!==null&&age>4,refresh_failed:state.status==='failed',fallback_available:state.status==='failed',error:state.error||null,source:state.source_name,last_attempt:state.last_attempt_at,fallback_at:state.fallback_at||null},history:{coverage:state.metadata?.history_v1||null,...history},diagnostics:state.diagnostics||diagnostics})}
 if(body.refresh_quote!==true&&action!=='eodhd')return await result(sourceState);
 if(action==='eodhd'&&(internal||sourceState.status!=='failed'))return json({ok:false,error:'EODHD_REQUIRES_SOURCE_FAILURE'},409);
 const owner=crypto.randomUUID();lock=await db('rpc/claim_public_source_v1',{method:'POST',body:JSON.stringify({p_key:key,p_owner:owner})});if(!lock?.acquired)return json({ok:false,error:'UPDATE_IN_PROGRESS',details:'Este instrumento ya se está actualizando. Reintenta en unos minutos.'},409);lock={key,owner};
 const current=await latest(),today=madridToday(),cursor=sourceState.metadata?.catching_up?sourceState.cursor_date:(current?.date&&sourceState.cursor_date?(current.date<sourceState.cursor_date?current.date:sourceState.cursor_date):(sourceState.cursor_date||current?.date||shiftDay(today,-7)));const endDay=symbol?shiftDay(today,-1):today;let from=shiftDay(cursor,-3),to=endDay;const cap=shiftDay(from,13);if(cap<to)to=cap;
 let series:PublicSeries;
 if(action==='public'&&!symbol&&current&&sourceState.metadata?.history_v1?.scan_to){
  series={source:sourceState.source_name||current.source,currency,rows:[],url:''};
  to=sourceState.cursor_date||endDay;
 }else if(action==='eodhd'){
 series=await manualEodSeries(isin,currency,symbol,listing,listings,from,endDay,db,diagnostics);
 }else{
 const meta=sourceState.metadata||{};
 try{
 if(target.institutions.includes('KUTXABANK')||/KUTXABANK/i.test(fund.manager||''))series=await kutxaSeries(isin,currency,from,!!sourceState.initialized);
 else if(symbol.startsWith('TRADEGATE:'))series=await tradegateRecentSeries(isin,currency,from,to,meta,db);
 else if(symbol.endsWith('.XETRA'))series=await xetraSeriesWithFallback(isin,currency,symbol,from,to,db);
 else if(isin==='ES0113900J37'&&symbol==='SAN.MC')series=await santanderSeries(isin,currency,from,to);
 else if(/GUINNESS/i.test((fund.manager||'')+' '+(fund.name||'')))series=await guinnessSeries(isin,currency,from,to,meta);
 else if(/chiquier/i.test((fund.manager||'')+' '+(fund.name||''))){const d=await fetchOfficialCsvSeries(isin);if(!d.ok)throw Error(d.reason||'Gestora no disponible');checkCurrency(d.currency!,currency);series={source:d.source!,url:d.sourceUrl!,currency,rows:d.rows.filter(x=>x.date>=from&&x.date<=to)}}
 else if(target.institutions.some((x:string)=>['BANKINTER','MYINVESTOR'].includes(x)))series=await bankSeriesWithAlternative(isin,currency,from,to);
 else throw Error('No hay una fuente pública validada para esta entidad y mercado');
 }catch(original){
  if(symbol||!(/KUTXABANK/i.test(fund.manager||'')||target.institutions.some((i:string)=>['KUTXABANK','BANKINTER','MYINVESTOR'].includes(i))))throw original;
  diagnostics.push({source:'Fuente principal',ok:false,detail:String(original).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,160)});
  to=endDay;
  if(!current||!sourceState.initialized){
   series=await firstPublicSeries(isin,currency,to);
   series.meta={...series.meta,fresh_scan:true};
   if(current){
    const same=series.rows.find(r=>r.date===current.date);
    if(series.rows.at(-1)!.date<current.date||same&&Math.abs(same.price/current.nav-1)>0.001)throw Error('Alta: VL anterior o incompatible con el guardado');
    series.rows=series.rows.filter(r=>r.date!==current.date);
   }
  }
  else try{series=await independentFtDaily(isin,currency,to,db)}
  catch(ftError){
   const v=await fetchVdos(isin);
   if(!v.ok||!('verifiedIsin' in v)||v.verifiedIsin!==isin||v.navCurrency!==currency||!v.navDate||!v.nav)throw Error('VDOS: ficha no validada · '+String(ftError));
   const date=checkedDate(v.navDate),price=checkedPrice(v.nav);
   if(date>to||date<current.date||date<shiftDay(to,-7))throw Error('VDOS: fecha no válida '+date);
   if(date===current.date&&Math.abs(price/checkedPrice(current.nav)-1)>0.001)throw Error('VDOS: VL distinto en la misma fecha');
   series={source:'VDOS · Quefondos',url:v.sourceUrl,currency,rows:date>current.date?[{date,price}]:[],meta:{vdos_checked_date:date}};
  }
 }
 }
 let historyCoverage=sourceState.metadata?.history_v1||null;
 if(action==='public'){const extended=await extendPublicHistory({isin,symbol,currency,fund,target,listings,listing,endDay,key,owner,retryHistory:body.include_history===true},series,sourceState,db);series=extended.series;historyCoverage=extended.history;}
 // Valid data must be obtained before any replacement of earlier prices.
 series.rows=uniquePoints(series.rows);if(!series.rows.length&&(!current||series.replace))throw Error('La fuente no publicó un VL/cierre válido');
 try{await storeDailyFx(currency,db)}catch(e){diagnostics.push({source:'BCE · cambio a EUR',ok:false,detail:String(e).slice(0,200)})}
 diagnostics.push({source:series.source,ok:true,detail:series.rows.length?`${series.rows.length} datos; fecha real ${series.rows.at(-1)!.date}`:'Sin nuevas sesiones en el intervalo; se conserva el último dato',url:series.url});
 await db('rpc/store_public_series_v1',{method:'POST',body:JSON.stringify({p_key:key,p_owner:owner,p_isin:isin,p_symbol:symbol,p_currency:currency,p_source:series.source,p_rows:series.rows,p_replace:series.replace===true,p_state:{status:action==='eodhd'?'failed':'ok',source_name:action==='eodhd'?sourceState.source_name:series.source,error:action==='eodhd'?sourceState.error:null,last_attempt_at:new Date().toISOString(),last_success_at:action==='eodhd'?sourceState.last_success_at:new Date().toISOString(),initialized:action==='eodhd'?!!sourceState.initialized:true,cursor_date:action==='eodhd'?sourceState.cursor_date:(series.replace?today:to),metadata:{...(sourceState.metadata||{}),...(series.meta||{}),...(historyCoverage?{history_v1:historyCoverage}:{}),catching_up:action==='eodhd'?sourceState.metadata?.catching_up:!series.replace&&to<endDay},diagnostics:[...(action==='eodhd'?sourceState.diagnostics||[]:[]),...diagnostics],fallback_at:action==='eodhd'?new Date().toISOString():null}})});
 if(action==='public'&&!symbol&&series.source==='Financial Times / Morningstar · VL histórico'&&series.meta?.catalog_nav)await persistCatalogNav(isin,currency,series.meta.catalog_nav,db);
 sourceState={...sourceState,metadata:{...(sourceState.metadata||{}),...(historyCoverage?{history_v1:historyCoverage}:{})},status:action==='eodhd'?'failed':'ok',error:action==='eodhd'?sourceState.error:null,source_name:action==='eodhd'?sourceState.source_name:series.source,diagnostics,fallback_at:action==='eodhd'?new Date().toISOString():null};
 if(!series.name&&!validFundName(fund.name)){const v=await fetchVdos(isin);if(v.ok&&validFundName(v.name))series.name=v.name}
 if(series.name&&validFundName(series.name)&&!(symbol&&series.name.includes('|')))await db(`funds?isin=eq.${isin}`,{method:'PATCH',body:JSON.stringify({name:series.name})});fund.name=series.name||fund.name;
 if(action==='public'&&historyCoverage?.status==='pending'&&!internal)await db('rpc/request_public_history_v1',{method:'POST',body:JSON.stringify({p_isin:isin,p_symbol:symbol})});
 return await result(sourceState,{reason:action==='eodhd'?'MANUAL_EODHD':'PUBLIC_SOURCE',rows_inserted:series.rows.length,requested:body.include_history===true,pending:action==='public'&&(!series.replace&&to<endDay||historyCoverage?.status==='pending'),fallback_used:action==='eodhd'});
 }catch(error){const detail=String(error).replace(/https?:\/\/[^\s]+/g,'[proveedor]').slice(0,350);if(db&&lock?.owner&&target){try{await db('rpc/fail_public_source_v1',{method:'POST',body:JSON.stringify({p_key:lock.key,p_owner:lock.owner,p_error:manualFallback&&sourceState?.error?sourceState.error+' · Alternativa EODHD: '+detail:detail})})}catch{}}
 return json({ok:false,error:'PUBLIC_SOURCE_FAILED',details:detail,fallback_available:true},502);
 }finally{if(db&&lock?.owner)try{await db('rpc/release_public_source_v1',{method:'POST',body:JSON.stringify({p_key:lock.key,p_owner:lock.owner})})}catch{}}
}
async function eodQuotaPublic(){const token=Deno.env.get('EODHD_API_TOKEN');if(!token)throw Error('EODHD no configurado');const u=new URL('https://eodhd.com/api/user');u.searchParams.set('api_token',token);u.searchParams.set('fmt','json');const d=await publicJson(u.href),day=new Date().toISOString().slice(0,10),limit=Number(d.dailyRateLimit),extra=Number(d.extraLimit||0),reported=Number(d.apiRequests);if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(reported)||reported<0||!Number.isFinite(extra)||extra<0)throw Error('Cuota EODHD no válida');const used=String(d.apiRequestsDate||'').slice(0,10)<day?0:reported;return{used,limit,extra,remaining:Math.max(0,limit-used)+extra,day,checked_at:new Date().toISOString(),reset_at:shiftDay(day,1)+'T00:00:00Z'}}
async function manualEodSeries(isin:string,currency:string,symbol:string,listing:any,listings:any[],from:string,to:string,db:any,diagnostics:any[]):Promise<PublicSeries>{
 const token=Deno.env.get('EODHD_API_TOKEN');if(!token)throw Error('EODHD no configurado');
 // An EODHD fallback must retain the selected exchange; a proxy is not silently used.
 const selected=symbol?(symbol.startsWith('TRADEGATE:')?listings.find((l:any)=>['TG','TRADEGATE'].includes(l.exchange_code)&&l.currency===currency&&!l.provider_symbol.startsWith('TRADEGATE:')):listing):listings.find((l:any)=>l.instrument_type==='FUND'&&l.currency===currency&&l.provider_symbol.endsWith('.EUFUND'));
 if(!selected)throw Error('EODHD no tiene una cotización guardada del mismo ISIN, moneda y mercado. No se ha consumido cuota.');
 const u=new URL('https://eodhd.com/api/eod/'+encodeURIComponent(selected.provider_symbol));for(const[k,v]of Object.entries({api_token:token,fmt:'json',period:'d',from,to}))u.searchParams.set(k,v);
 const canonical=new URL(u);canonical.searchParams.delete('api_token');const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical.href));const key=Array.from(new Uint8Array(hash)).map(x=>x.toString(16).padStart(2,'0')).join(''),owner=crypto.randomUUID();const c=await db('rpc/claim_eodhd_request_v1',{method:'POST',body:JSON.stringify({p_key:key,p_owner:owner})});let text='',status=200;
 if(c.state==='ready'){text=c.body;status=c.status}else if(c.state==='acquired'){try{const q=await eodQuotaPublic();if(q.remaining<1)throw Error('Cuota diaria EODHD agotada');const r=await fetch(u.href,{signal:AbortSignal.timeout(18000)});status=r.status;text=(await r.text()).split(token).join('[oculto]')}catch(e){status=503;text=String(e).split(token).join('[oculto]')}await db('rpc/finish_eodhd_request_v1',{method:'POST',body:JSON.stringify({p_key:key,p_owner:owner,p_status:status,p_body:text})})}else throw Error('Ya se está consultando EODHD; no se duplica la llamada');
 if(status!==200)throw Error('EODHD HTTP '+status+': '+text.slice(0,180));const data=JSON.parse(text);if(!Array.isArray(data)||!data.length)throw Error('EODHD no devolvió precios válidos');const points=data.map((x:any)=>({date:checkedDate(x.date),price:checkedPrice(x.close)})).filter((x:any)=>x.date>=from&&x.date<=to);diagnostics.push({source:'EODHD · alternativa manual',ok:true,detail:c.state==='ready'?'Consulta compartida reutilizada':'Consulta solicitada por el usuario'});return{source:'EODHD · alternativa manual',url:'https://eodhd.com/',currency,rows:uniquePoints(points)};
}
Deno.serve(handleResolver);
