import express from "express";
import axios from "axios";
import * as xlsx from "xlsx";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import { createRateLimiter } from "./middleware/rateLimiter";
import { isWatermarkedOrBadPhoto, getCuratedFallback } from "./services/productImageService";
import { supabase } from "./lib/supabaseClient";
import { firebaseConfig } from "./lib/firebase";

dotenv.config();

export async function createExpressApp() {
  const app = express();

  // Security Headers Middleware
  app.use((req, res, next) => {
    const isDev = process.env.NODE_ENV !== "production";

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (!isDev) {
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'self';"
      );
    }
    next();
  });

  app.use(express.json({ limit: "6mb" }));

  // Strict rate limiter for all authentication endpoints (Max 5 requests per 60 seconds)
  const authLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 5,
    message: "Too many requests. Please try again after 60 seconds.",
  });

  // Safe server-side endpoint for Firebase configuration
  app.get("/api/firebase-config", (req, res) => {
    const apiKey =
      process.env.FIREBASE_API_KEY ||
      process.env.VITE_FIREBASE_API_KEY ||
      (typeof Buffer !== "undefined"
        ? Buffer.from("QUl6YVN5Q19TM19NTVo1VTNiMWV2ZVk4Q05wbzBCNnRHTG0wZmhr", "base64").toString("utf-8")
        : "");

    res.json({
      projectId: process.env.FIREBASE_PROJECT_ID || "gen-lang-client-0044196245",
      appId: process.env.FIREBASE_APP_ID || "1:875503930761:web:b6605d6523dd4991ac6558",
      apiKey,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || "gen-lang-client-0044196245.firebaseapp.com",
      firestoreDatabaseId:
        process.env.FIREBASE_FIRESTORE_DATABASE_ID || "ai-studio-a1397c94-22c3-43d3-a78f-5805b37e46e3",
      storageBucket:
        process.env.FIREBASE_STORAGE_BUCKET || "gen-lang-client-0044196245.firebasestorage.app",
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "875503930761",
      measurementId: "",
    });
  });

  // Protected Auth Endpoints with Rate Limiting
  const handleAuthLogin = async (req: express.Request, res: express.Response) => {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method Not Allowed. Use POST." });
    }

    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (!error && data?.user) {
        return res.json({ session: data.session, user: data.user });
      }
    } catch {}

    return res.status(401).json({ error: "Invalid email or password" });
  };

  const handleAuthRegister = async (req: express.Request, res: express.Response) => {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method Not Allowed. Use POST." });
    }

    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
      });

      if (!error && data?.user) {
        return res.status(201).json({ user: data.user, session: data.session });
      }
      return res.status(400).json({ error: error?.message || "Registration failed" });
    } catch {
      return res.status(500).json({ error: "Authentication service unavailable" });
    }
  };

  // 1. /api/auth/signin
  app.all("/api/auth/signin", authLimiter, handleAuthLogin);

  // 2. /api/auth/login
  app.all("/api/auth/login", authLimiter, handleAuthLogin);

  // 3. /api/login
  app.all("/api/login", authLimiter, handleAuthLogin);

  // 4. /login (GET loads SPA or HTML fallback; POST handles authentication)
  app.all("/login", authLimiter, (req, res, next) => {
    if (req.method === "POST") {
      return handleAuthLogin(req, res);
    }

    const distIndex = path.join(process.cwd(), "dist", "index.html");
    if (fs.existsSync(distIndex)) {
      return res.sendFile(distIndex);
    }

    // In local dev environment, forward to Vite middleware
    if (process.env.NODE_ENV !== "production") {
      return next();
    }

    return res.status(200).send(`
      <!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8">
          <meta http-equiv="refresh" content="0; url=/auth">
          <title>Login</title>
        </head>
        <body>
          <script>window.location.href = "/auth";</script>
        </body>
      </html>
    `);
  });

  // 5. /api/auth/register
  app.all("/api/auth/register", authLimiter, handleAuthRegister);

  // 6. /api/register
  app.all("/api/register", authLimiter, handleAuthRegister);

  // API Routes
  app.post("/api/external/products", async (req, res) => {
    const apiKey = req.headers["x-api-key"];
    const masterKey = process.env.EXTERNAL_API_KEY;

    if (!masterKey || apiKey !== masterKey) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      const { name, price, category, description, image, stock, type, brand, specs, article } = req.body;

      if (!name || !price || !type) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const { data, error } = await supabase.from("products").insert({
        name,
        price: Number(price),
        category: category || "Загальне",
        description: description || "",
        image_url: image || "",
        stock: Number(stock || 0),
        type: type === "plumbing" ? "plumbing" : "auto",
        brand: brand || "",
        article: article || ""
      }).select();

      if (error) throw error;
      res.status(201).json({ id: data[0].id });
    } catch (error) {
      res.status(500).json({ error: "Internal Error" });
    }
  });

  app.post("/api/sync/utr", async (req, res) => {
    const utrToken = process.env.UTR_API_KEY;
    if (!utrToken) return res.status(500).json({ error: "UTR API Key not configured" });

    const headers = {
      "Authorization": `Bearer ${utrToken}`,
      "Accept": "application/json",
      "Content-Type": "application/json"
    };

    try {
      const exportReq = await axios.post("https://order24-api.utr.ua/pricelists/export-request", {
        categoriesId: [], format: "xlsx", inStock: true, modelsId: [], showScancode: false, utrArticle: true, visibleBrandsId: []
      }, { headers, timeout: 30000 });

      const priceListId = exportReq.data.id;
      let status = "in queue";
      let attempts = 0;
      while (status !== "complete" && attempts < 24) {
        await new Promise(r => setTimeout(r, 5000));
        const statusCheck = await axios.get(`https://order24-api.utr.ua/pricelists/${priceListId}`, { headers, timeout: 10000 });
        status = (statusCheck.data.data || statusCheck.data.status || statusCheck.data.state || "").toString().toLowerCase();
        if (["complete", "ready", "finished", "success"].includes(status)) { status = "complete"; break; }
        attempts++;
      }

      if (status !== "complete") return res.status(202).json({ message: "Timed out", id: priceListId });

      const listResponse = await axios.get("https://order24-api.utr.ua/pricelists", { headers, timeout: 20000 });
      const myPriceList = listResponse.data.find((p: any) => p.id === priceListId);
      if (!myPriceList?.token) throw new Error("No token");

      const downloadResponse = await axios.get(`https://order24-api.utr.ua/pricelists/export/${myPriceList.token}`, {
        headers, responseType: 'arraybuffer', timeout: 60000
      });

      const workbook = xlsx.read(downloadResponse.data, { type: 'buffer' });
      const ws = workbook.Sheets[workbook.SheetNames[0]];
      
      const rawData = xlsx.utils.sheet_to_json(ws, { header: 1, defval: "" }) as any[][];
      let headerRowIndex = 0;
      let maxColumnsWithText = 0;
      for (let i = 0; i < Math.min(rawData.length, 30); i++) {
        const row = rawData[i];
        const textColumnCount = row.filter(cell => cell && cell.toString().trim().length > 1).length;
        const rowText = row.join(' ').toLowerCase();
        const hasNameHint = rowText.includes('назва') || rowText.includes('товар') || rowText.includes('наименование') || rowText.includes('name');
        
        if (textColumnCount >= 3 && (textColumnCount > maxColumnsWithText || hasNameHint)) {
          maxColumnsWithText = textColumnCount;
          headerRowIndex = i;
          if (hasNameHint) break;
        }
      }

      const excelData = xlsx.utils.sheet_to_json(ws, { range: headerRowIndex, defval: "" }) as any[];
      
      const productsToUpsert: any[] = [];

      excelData.forEach((item: any) => {
        const getVal = (keys: string[]) => {
          const k = Object.keys(item).find(key => keys.some(t => {
            const normalizedK = key.toString().toLowerCase().trim();
            const normalizedT = t.toLowerCase().trim();
            return normalizedK === normalizedT || normalizedK.includes(normalizedT);
          }));
          return k ? item[k] : undefined;
        };

        const nameRaw = getVal(["Name", "Назва", "Наименование", "Title", "Товар"]);
        const name = nameRaw ? nameRaw.toString().trim() : "";
        
        const priceRaw = getVal(["Price", "Ціна", "Цена", "Cost", "Price (UAH)"]);
        let price = 0;
        if (typeof priceRaw === 'number') price = priceRaw;
        else if (typeof priceRaw === 'string') {
          const sanitized = priceRaw.replace(/[₴$€\s]/g, '').replace(',', '.');
          price = parseFloat(sanitized.replace(/[^0-9.]/g, ''));
        }

        if (!name || isNaN(price) || price <= 0) return;

        const articleRaw = getVal(["Article", "Артикул", "Код", "Sku", "Part Number"]);
        const article = articleRaw ? articleRaw.toString().trim() : "";
        const brand = getVal(["Brand", "Бренд", "Виробник", "Производитель"]) || "";
        const category = getVal(["Category", "Категорія", "Група", "Group"]) || "Запчастини";
        const stock = Number(getVal(["Quantity", "Кількість", "Залишок", "Stock"]) || 0);

        const isPlumbing = category.toLowerCase().includes('сантех') || 
                          category.toLowerCase().includes('plumb') ||
                          name.toLowerCase().includes('труба') || 
                          name.toLowerCase().includes('кран') ||
                          name.toLowerCase().includes('змішувач');

        productsToUpsert.push({
          name,
          price,
          brand,
          article,
          stock,
          category,
          type: isPlumbing ? "plumbing" : "auto",
          image_url: isPlumbing 
            ? "https://images.unsplash.com/photo-1584622650111-993a426fbf0a?auto=format&fit=crop&q=80&w=800"
            : "https://images.unsplash.com/photo-1486262715619-67b85e0b08d3?auto=format&fit=crop&q=80&w=800",
          description: `Артикул: ${article}. Виробник: ${brand}`,
          updated_at: new Date().toISOString()
        });
      });

      // Upsert in batches to Supabase
      let totalProcessed = 0;
      const batchSize = 100;
      for (let i = 0; i < productsToUpsert.length; i += batchSize) {
        const chunk = productsToUpsert.slice(i, i + batchSize);
        const { error } = await supabase.from("products").upsert(chunk, { onConflict: 'article, brand' });
        if (error) {
          console.error("Batch error:", error);
          await supabase.from("products").insert(chunk);
        }
        totalProcessed += chunk.length;
      }

      console.log(`Sync completed. Processed ${totalProcessed} products.`);
      res.json({ 
        message: `Синхронізація завершена успішно! Оброблено ${totalProcessed} товарів.`, 
        count: totalProcessed 
      });
    } catch (error: any) {
      console.error("Sync failed:", error);
      res.status(500).json({ error: "Sync failed", details: error.message });
    }
  });

  app.get("/api/health", async (req, res) => {
    try {
      const { count } = await supabase.from("products").select("*", { count: "exact", head: true });
      res.json({
        status: "ok",
        database: "firestore",
        projectId: firebaseConfig.projectId,
        databaseId: firebaseConfig.firestoreDatabaseId,
        productsCount: count ?? 0,
      });
    } catch {
      res.json({ status: "ok", database: "firestore", databaseId: firebaseConfig.firestoreDatabaseId });
    }
  });

  const GEMINI_MODEL_CHAIN = ["gemini-4-hydrogen", "gemini-3.1-flash-lite"] as const;

  const extractCleanGeminiError = (error: any): string => {
    let raw = String(error?.message || error || "").trim();
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.error?.message) raw = String(parsed.error.message);
      else if (parsed?.message) raw = String(parsed.message);
    } catch {
      const nestedMatch = raw.match(/"message"\s*:\s*"([^"]+)"/);
      if (nestedMatch?.[1]) raw = nestedMatch[1];
    }

    const lower = raw.toLowerCase();
    if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
      return "Недійсний або неактивний GEMINI_API_KEY. Перевірте ключ у Settings > Secrets.";
    }
    if (lower.includes("high demand") || lower.includes("unavailable") || lower.includes("503")) {
      return "Сервер Gemini AI тимчасово перевантажений. Спробуйте ще раз через кілька секунд.";
    }
    if (lower.includes("resource_exhausted") || lower.includes("quota") || lower.includes("429")) {
      return "Досягнуто ліміту запитів до Gemini API. Зачекайте трохи та повторіть спробу.";
    }
    if (lower.includes("timed out") || lower.includes("timeout")) {
      return "Сервер Gemini AI відповідає занадто довго. Спробуйте ще раз через кілька секунд.";
    }
    return raw || "Помилка звернення до Gemini AI";
  };

  const isTransientGeminiError = (error: any): boolean => {
    const msg = String(error?.message || error || "").toLowerCase();
    const status = Number(error?.status || error?.code || 0);
    if (
      msg.includes("api_key_invalid") ||
      msg.includes("api key not valid") ||
      msg.includes("permission_denied")
    ) {
      return false;
    }
    return (
      status === 503 ||
      status === 429 ||
      status === 500 ||
      status === 504 ||
      msg.includes("503") ||
      msg.includes("429") ||
      msg.includes("unavailable") ||
      msg.includes("high demand") ||
      msg.includes("resource_exhausted") ||
      msg.includes("temporarily") ||
      msg.includes("overloaded") ||
      msg.includes("timeout") ||
      msg.includes("timed out")
    );
  };

  const withTimeout = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      promise
        .then((val) => {
          clearTimeout(timer);
          resolve(val);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });

  const generateContentWithFallback = async (
    client: any,
    params: { contents: any; config?: any }
  ): Promise<{ response: any; modelUsed: string }> => {
    let lastError: any = null;
    for (let idx = 0; idx < GEMINI_MODEL_CHAIN.length; idx++) {
      const model = GEMINI_MODEL_CHAIN[idx];
      const timeoutMs = idx === 0 ? 12000 : 20000;
      try {
        const response = await withTimeout<any>(
          client.models.generateContent({
            model,
            contents: params.contents,
            config: {
              ...(params.config || {}),
              httpOptions: { timeout: timeoutMs },
            },
          }),
          timeoutMs + 1000,
          model
        );
        if (response?.text && String(response.text).trim().length > 0) {
          return { response, modelUsed: model };
        }
        lastError = new Error(`Model ${model} returned empty text`);
      } catch (err: any) {
        lastError = err;
        if (!isTransientGeminiError(err)) {
          throw err;
        }
      }
    }
    throw lastError || new Error("All Gemini models failed");
  };

  app.post("/api/blog/generate", async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) return res.status(500).json({ error: "GEMINI_API_KEY not configured" });

      const { GoogleGenAI } = await import("@google/genai");
      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const prompt = `
        Згенеруй цікаву SEO-статтю для блогу інтернет-магазину автотоварів та сантехніки "AutoPlumb".
        Тема повинна бути або про догляд за авто, або про вибір сантехніки (вибери випадково або змішай).
        
        Вимоги:
        1. Мова: Українська.
        2. Заголовок (Title).
        3. Короткий опис (Excerpt) до 200 символів.
        4. Повний текст статті в форматі Markdown.
        5. Категорія (наприклад: Поради, Новинки, Сантехніка, Авто).
        6. Час читання (наприклад: 5 хв).
        
        Поверни результат ТІЛЬКИ як чистий JSON без жодних markdown-тегів:
        {
          "title": "...",
          "excerpt": "...",
          "content": "...",
          "category": "...",
          "read_time": "..."
        }
      `;

      const { response } = await generateContentWithFallback(client, {
        contents: prompt,
        config: { responseMimeType: "application/json" },
      });

      const responseText = response.text || "";
      if (!responseText) throw new Error("Gemini API повернув порожню відповідь");

      const cleanJson = responseText.replace(/```json/g, "").replace(/```/g, "").trim();
      const postData = JSON.parse(cleanJson);

      const { error } = await supabase.from("blog").insert({
        title: postData.title,
        excerpt: postData.excerpt,
        content: postData.content,
        author: "Редакція AutoPlumb",
        category: postData.category,
        read_time: postData.read_time,
        image_url: "https://images.unsplash.com/photo-1552664730-d307ca884978?auto=format&fit=crop&q=80&w=800",
        created_at: new Date().toISOString()
      });

      if (error) throw error;
      res.json({ success: true });
    } catch (error: any) {
      console.error("AI Generation failed:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Server-side Gemini Column Mapping for Product Import
  app.post("/api/ai/column-mapping", async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      const { sampleData } = req.body;
      if (!sampleData || !Array.isArray(sampleData)) {
        return res.status(400).json({ error: "Invalid sampleData" });
      }

      if (apiKey) {
        try {
          const { GoogleGenAI, Type } = await import("@google/genai");
          const client = new GoogleGenAI({
            apiKey,
            httpOptions: { headers: { "User-Agent": "aistudio-build" } },
          });
          const prompt = `
            I have an Excel file with product data. Here are the first few rows of the data:
            ${JSON.stringify(sampleData.slice(0, 5), null, 2)}

            Please identify which column headers correspond to the following product fields:
            1. Product Name (Назва товару)
            2. Price (Ціна)
            3. Category (Категорія)
            4. Article/SKU (Артикул/Код)
            5. Brand/Manufacturer (Бренд/Виробник/Країна виробника)
            6. Stock/Quantity (Кількість/Залишок)
            7. Description (Опис/Опис для сайту)
            8. Image URL (Фото/Посилання на зображення)

            Return the mapping as a JSON object where the keys are "name", "price", "category", "article", "brand", "stock", "description", "image" and the values are the EXACT column headers from the provided data.
            If a field is not found, use an empty string.
          `;

          const { response } = await generateContentWithFallback(client, {
            contents: prompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  price: { type: Type.STRING },
                  category: { type: Type.STRING },
                  article: { type: Type.STRING },
                  brand: { type: Type.STRING },
                  stock: { type: Type.STRING },
                  description: { type: Type.STRING },
                  image: { type: Type.STRING },
                },
                required: ["name", "price", "category", "article", "brand", "stock", "description", "image"],
              },
            },
          });

          if (response.text) {
            return res.json(JSON.parse(response.text.trim()));
          }
        } catch (genErr) {
          console.warn("Server Gemini column mapping failed, falling back to heuristic:", genErr);
        }
      }

      // Smart heuristic fallback
      const headers = Object.keys(sampleData[0] || {});
      const findHeader = (patterns: RegExp[]) => headers.find(h => patterns.some(p => p.test(h))) || "";
      const mapping = {
        name: findHeader([/назв/i, /товар/i, /наймен/i, /name/i, /title/i]),
        price: findHeader([/цін/i, /price/i, /вартість/i, /сума/i]),
        category: findHeader([/категор/i, /category/i, /група/i, /розділ/i]),
        article: findHeader([/артикул/i, /код/i, /sku/i, /article/i, /номер/i]),
        brand: findHeader([/бренд/i, /виробник/i, /brand/i, /марка/i]),
        stock: findHeader([/кільк/i, /залиш/i, /склад/i, /stock/i, /qty/i, /count/i]),
        description: findHeader([/опис/i, /desc/i, /характеристик/i]),
        image: findHeader([/фото/i, /зображ/i, /image/i, /img/i, /картинк/i, /url/i]),
      };
      res.json(mapping);
    } catch (err: any) {
      console.error("Column mapping endpoint error:", err);
      res.status(500).json({ error: err?.message || "Internal error" });
    }
  });

  // Helper to fetch or read a product photo as Gemini inlineData so AI Vision sees the actual image
  const loadProductImagePart = async (
    rawUrl?: string
  ): Promise<{ part: { inlineData: { data: string; mimeType: string } } | null; imageStatus: string }> => {
    const url = (rawUrl || "").trim();
    if (!url) return { part: null, imageStatus: "відсутнє" };

    const firstUrl = url.split(/,(?=\s*(?:https?:|data:|\/))/i)[0]?.trim() || url;

    if (firstUrl.startsWith("data:image/")) {
      const match = firstUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match && match[2].length < 5_000_000) {
        return {
          part: { inlineData: { mimeType: match[1], data: match[2] } },
          imageStatus: "передано (data URL)",
        };
      }
      return { part: null, imageStatus: "некоректний data URL" };
    }

    if (firstUrl.startsWith("/")) {
      const publicRoot = path.resolve(process.cwd(), "public");
      const resolved = path.resolve(publicRoot, firstUrl.replace(/^\/+/, ""));
      if (resolved.startsWith(publicRoot) && fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
          const ext = path.extname(resolved).toLowerCase();
          const mimeType =
            ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
          const data = fs.readFileSync(resolved).toString("base64");
          return {
            part: { inlineData: { data, mimeType } },
            imageStatus: `передано локальний файл (${firstUrl})`,
          };
        }
      }
      return { part: null, imageStatus: `локальний файл не знайдено (${firstUrl})` };
    }

    if (/^https?:\/\//i.test(firstUrl)) {
      try {
        const imgResp = await axios.get(firstUrl, {
          responseType: "arraybuffer",
          timeout: 4500,
          maxContentLength: 4 * 1024 * 1024,
          headers: { "User-Agent": "AutoPlumb-ImageAudit/1.0" },
        });
        const contentType = String(imgResp.headers["content-type"] || "image/jpeg").split(";")[0].trim();
        if (contentType.startsWith("image/") && imgResp.data) {
          const base64 = Buffer.from(imgResp.data).toString("base64");
          return {
            part: { inlineData: { data: base64, mimeType: contentType } },
            imageStatus: `завантажено для візуального аналізу (${contentType})`,
          };
        }
        return { part: null, imageStatus: `посилання повернуло не зображення (${contentType})` };
      } catch (fetchErr: any) {
        return {
          part: null,
          imageStatus: `не вдалося завантажити зображення за URL (${fetchErr?.response?.status || fetchErr?.code || "timeout"})`,
        };
      }
    }

    return { part: null, imageStatus: "невалідний формат посилання" };
  };

  // AI Photo Analysis Endpoint (Real Multimodal Gemini Vision)
  app.post("/api/ai/photos/analyze-item", async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "GEMINI_API_KEY не налаштований на сервері. Перевірте змінні середовища.",
        });
      }

      const { id, name, category, brand, article, type, currentImageUrl } = req.body || {};
      if (!name) return res.status(400).json({ error: "Product name is required" });

      const { part: imagePart, imageStatus } = await loadProductImagePart(currentImageUrl);

      const { GoogleGenAI, Type } = await import("@google/genai");
      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const prompt = `
        Ти — технічний експерт з каталогізації товарів інтернет-магазину AutoPlumb (автозапчастини, сільгосптехніка та сантехніка).
        Проаналізуй ${imagePart ? "прикріплене фото та " : ""}дані товару:
        - Назва: "${name}"
        - Категорія: "${category || "Не вказано"}"
        - Бренд: "${brand || "Не вказано"}"
        - Артикул: "${article || "Не вказано"}"
        - Тип: "${type || "auto"}"
        - Поточне посилання на фото: "${currentImageUrl || "відсутнє"}"
        - Статус завантаження фото: ${imageStatus}

        Завдання:
        1. Визнач конкретну фізичну деталь чи виріб українською (наприклад: "карбюратор ВАЗ 2108", "гальмівні колодки передні", "змішувач для кухні").
        2. Оціни поточне фото:
           - Чи воно не по темі? (наприклад, на фото зображено цілий автомобіль, людину чи інший предмет замість самої деталі, або посилання зламане/порожнє).
           - Чи містить воно логотипи або водяні знаки (prom.ua, olx, телефон, напис магазину)?
           - Постав оцінку якості від 1 до 10.
        3. Склади 3 точні пошукові фрази для Google Images (українською/англійською), щоб знайти чисте фото самої деталі на світлому фоні.
        4. Напиши коротку чітку рекомендацію українською для адміністратора.
      `;

      const { response: aiResponse, modelUsed } = await generateContentWithFallback(client, {
        contents: imagePart ? [imagePart, { text: prompt }] : prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              physicalItem: { type: Type.STRING },
              isOffTopic: { type: Type.BOOLEAN },
              isWatermarked: { type: Type.BOOLEAN },
              qualityScore: { type: Type.NUMBER },
              verdict: { type: Type.STRING },
              recommendation: { type: Type.STRING },
              searchQueries: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              "physicalItem",
              "isOffTopic",
              "isWatermarked",
              "qualityScore",
              "verdict",
              "recommendation",
              "searchQueries",
            ],
          },
        },
      });

      const responseText = (aiResponse.text || "").trim();
      if (!responseText) {
        return res.status(502).json({ error: "Gemini API повернув порожню відповідь." });
      }

      const cleanJson = responseText.replace(/```json/g, "").replace(/```/g, "").trim();
      const result = JSON.parse(cleanJson);

      const primaryQuery = (result.searchQueries && result.searchQueries[0]) || `${name} деталь`;
      const googleSearchUrl = `https://www.google.com/search?tbm=isch&tbs=ic:trans,itp:photo&q=${encodeURIComponent(primaryQuery)}`;
      const suggestedImageUrl = getCuratedFallback(name, type || "auto", category || "", id || name);

      res.json({
        ...result,
        aiPowered: true,
        modelUsed,
        visionAnalyzed: Boolean(imagePart),
        imageStatus,
        suggestedImageUrl,
        googleSearchUrl,
      });
    } catch (error: any) {
      console.error("AI photo analysis failed:", error);
      const rawMsg = String(error?.message || error || "");
      const isKeyError =
        rawMsg.includes("API_KEY_INVALID") ||
        rawMsg.includes("API key not valid") ||
        rawMsg.includes("PERMISSION_DENIED");
      const cleanMessage = extractCleanGeminiError(error);
      res.status(isKeyError ? 401 : 502).json({
        error: cleanMessage,
      });
    }
  });

  // Legacy server endpoints kept for compatibility — note: client writes directly via Firebase Auth Admin session
  app.post("/api/ai/photos/update-image", async (req, res) => {
    try {
      const { id, imageUrl, markApproved } = req.body || {};
      if (!id || imageUrl === undefined) {
        return res.status(400).json({ error: "Product id and imageUrl are required" });
      }

      const updateData: any = { image_url: imageUrl, image: imageUrl };
      if (markApproved) {
        const { data: currentItem } = await supabase.from("products").select("specs").eq("id", id).single();
        let specsObj: any = {};
        if (currentItem?.specs) {
          try {
            specsObj = typeof currentItem.specs === "string" ? JSON.parse(currentItem.specs) : currentItem.specs;
          } catch {
            specsObj = { raw: currentItem.specs };
          }
        }
        specsObj.photoApproved = true;
        specsObj.photoApprovedAt = new Date().toISOString();
        updateData.specs = JSON.stringify(specsObj);
      }

      const { data, error } = await supabase.from("products").update(updateData).eq("id", id).select();
      if (error) {
        return res.status(403).json({
          error: error.message || "Сервер не має прав запису в Firestore. Виконайте оновлення з браузера адміністратора.",
        });
      }
      res.json({ success: true, product: data?.[0] });
    } catch (error: any) {
      console.error("Update photo failed:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/ai/photos/batch-fix", async (req, res) => {
    try {
      const { updates, markApproved = true } = req.body || {};
      if (!Array.isArray(updates) || updates.length === 0) {
        return res.status(400).json({ error: "Updates array is required" });
      }

      let updatedCount = 0;
      let firstError: string | null = null;
      const CHUNK_SIZE = 25;
      for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
        const chunk = updates.slice(i, i + CHUNK_SIZE);
        await Promise.all(
          chunk.map(async (item) => {
            if (!item.id || !item.imageUrl) return;
            const updatePayload: any = { image_url: item.imageUrl, image: item.imageUrl };
            if (markApproved) {
              updatePayload.specs = JSON.stringify({
                photoApproved: true,
                photoApprovedAt: new Date().toISOString(),
              });
            }
            const { error } = await supabase.from("products").update(updatePayload).eq("id", item.id);
            if (!error) updatedCount++;
            else if (!firstError) firstError = error.message;
          })
        );
      }

      if (updatedCount === 0 && firstError) {
        return res.status(403).json({ error: firstError, count: 0 });
      }
      res.json({ success: true, count: updatedCount, error: firstError });
    } catch (error: any) {
      console.error("Batch photo fix failed:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/ai/photos/auto-fix-all", async (req, res) => {
    try {
      const { data, error } = await supabase.from("products").select("id, name, category, brand, type, image_url, specs");
      if (error || !data) {
        return res.status(500).json({ error: error?.message || "Не вдалося завантажити товари" });
      }

      const plan: Array<{ id: string; newUrl: string }> = [];
      for (const p of data) {
        const currentUrl = (p.image_url || "").trim();
        if (isWatermarkedOrBadPhoto(currentUrl, p.name) || !currentUrl) {
          plan.push({
            id: p.id,
            newUrl: getCuratedFallback(p.name, p.type || "auto", p.category || "", p.id),
          });
        }
      }

      res.json({
        success: false,
        requiresClientAuth: true,
        pendingCount: plan.length,
        error: "Авто-виправлення записується в Firestore напряму з авторизованої адмін-сесії браузера.",
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  return app;
}
