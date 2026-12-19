import { getAdminAuthHeaders } from "../lib/firebase";

export interface ColumnMapping {
  name: string;
  price: string;
  purchase_price?: string;
  warehouse_location?: string;
  type?: string;
  category: string;
  article: string;
  brand: string;
  stock: string;
  description: string;
  image: string;
}

const TYPE_VALUE_REGEX = /^(?:авто(?:товар\w*|запчастин\w*)?|сантех(?:нік\w*)?|auto|plumbing|запчастин\w*|авто\s*та\s*мото)$/i;

export function detectTypeColumnFromSamples(
  headers: string[],
  sampleData: any[],
  excludeHeaders: Set<string>
): string {
  const rows = Array.isArray(sampleData) ? sampleData.slice(0, 50) : [];
  if (rows.length === 0) return "";
  for (const h of headers) {
    if (excludeHeaders.has(h)) continue;
    let nonEmpty = 0;
    let matches = 0;
    for (const row of rows) {
      const val = row?.[h];
      if (val === undefined || val === null) continue;
      const s = String(val).trim();
      if (!s) continue;
      nonEmpty++;
      if (TYPE_VALUE_REGEX.test(s) || /(?:автотовар|автозапчастин|сантехнік)/i.test(s)) {
        matches++;
      }
    }
    if (nonEmpty >= 2 && matches / nonEmpty >= 0.65) {
      return h;
    }
  }
  return "";
}

export async function getColumnMapping(sampleData: any[]): Promise<ColumnMapping | null> {
  try {
    const authHeaders = await getAdminAuthHeaders();
    const res = await fetch("/api/ai/column-mapping", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ sampleData }),
    });
    if (!res.ok) {
      throw new Error(`Server returned ${res.status}`);
    }
    return await res.json();
  } catch (error) {
    console.warn("Client column mapping fetch failed, using local heuristics:", error);
    const headers = Object.keys((sampleData && sampleData[0]) || {});
    const isPurchaseHeader = (h: string) => /закуп|собіварт|себестоим|вхідн|purchase|cost\s*price|buy\s*price|опт/i.test(h);
    const isMetaNameHeader = (h: string) => /стан\s*назв|статус\s*назв|збіг|дубл/i.test(h);
    const isLocationHeader = (h: string) =>
      !/на\s*сайт/i.test(h) &&
      (/^місце$/i.test(h.trim()) ||
        /^место$/i.test(h.trim()) ||
        /місце\s*(на\s*склад|зберіг)|место\s*на\s*склад|полиц|стелаж|комірк|ячейк|локаці|warehouse|location|shelf|bin/i.test(h));
    const findHeader = (patterns: RegExp[], exclude?: (h: string) => boolean) =>
      headers.find((h) => (!exclude || !exclude(h)) && patterns.some((p) => p.test(h))) || "";
    const detectedName =
      findHeader([/seo[- ]?назв/i, /назва\s*товару/i], isMetaNameHeader) ||
      findHeader([/назв/i, /товар/i, /наймен/i, /name/i, /title/i], isMetaNameHeader);
    const detectedPrice =
      findHeader([/^продаж[аи]?$/i, /ціна\s*продаж/i, /продаж/i, /роздріб/i, /на\s*сайт/i, /sale\s*price/i], isPurchaseHeader) ||
      findHeader([/цін/i, /цен/i, /price/i, /вартість/i, /сума/i], isPurchaseHeader);
    const detectedPurchase = findHeader([/закуп/i, /собіварт/i, /себестоим/i, /вхідн/i, /purchase/i, /cost\s*price/i, /buy\s*price/i]);
    const detectedWarehouse = findHeader([/^місце$/i, /^место$/i, /місце\s*(на\s*склад|зберіг)/i, /место\s*на\s*склад/i, /полиц/i, /стелаж/i, /комірк/i, /ячейк/i, /локаці/i, /warehouse/i, /location/i, /shelf/i, /bin/i], (h) => /на\s*сайт|кільк|залиш|наявн/i.test(h));
    const detectedStock = findHeader([/залиш/i, /остат/i, /кільк/i, /наявн/i, /stock/i, /qty/i, /count/i], isLocationHeader);

    const reserved = new Set([detectedName, detectedPrice, detectedPurchase, detectedWarehouse, detectedStock].filter(Boolean));
    const detectedType =
      detectTypeColumnFromSamples(headers, sampleData, reserved) ||
      findHeader([/авто.*сантех/i, /розділ/i, /напрям/i, /відділ/i, /секц/i, /^тип/i, /тип\s*товар/i, /місце\s*на\s*сайт/i, /^type$/i, /^section$/i], (h) => reserved.has(h) || isLocationHeader(h));
    const detectedCategory = findHeader(
      [/категор/i, /підкатегор/i, /category/i, /група/i, /group/i],
      (h) => reserved.has(h) || h === detectedType
    );

    return {
      name: detectedName,
      purchase_price: detectedPurchase,
      price: detectedPrice,
      warehouse_location: detectedWarehouse,
      type: detectedType,
      category: detectedCategory,
      article: findHeader([/артикул/i, /код/i, /sku/i, /article/i, /номер/i]),
      brand: findHeader([/бренд/i, /виробник/i, /brand/i, /марка/i]),
      stock: detectedStock,
      description: findHeader([/опис/i, /desc/i, /характеристик/i], (h) => h === detectedName || isMetaNameHeader(h)),
      image: findHeader([/фото/i, /зображ/i, /image/i, /img/i, /картинк/i, /url/i]),
    };
  }
}

export async function getGeminiResponse(prompt: string, _products?: any[]) {
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: prompt }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.response || null;
  } catch (error) {
    console.error("Error calling server chat:", error);
    return null;
  }
}
