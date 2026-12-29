import express from "express";
import axios from "axios";
import * as xlsx from "xlsx";
import path from "path";
import fs from "fs";
import dns from "node:dns/promises";
import net from "node:net";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { getApps, getApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { createRateLimiter } from "./middleware/rateLimiter";
import {
  isWatermarkedOrBadPhoto,
  getCuratedFallback,
  WATERMARK_DOMAINS,
  WHOLE_VEHICLE_PATTERNS,
  BROKEN_OR_PLACEHOLDER_PATTERNS,
  KNOWN_OFF_TOPIC_OR_BAD_URLS,
} from "./services/productImageService";
import { supabase } from "./lib/supabaseClient";
import { firebaseConfig } from "./lib/firebase";
import { ADMIN_EMAILS } from "./config/adminConfig";
import { fallbackBlogPosts } from "./data/fallbackPosts";

dotenv.config();

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const isPrivateOrReservedIp = (ipRaw: string): boolean => {
  const ip = ipRaw.replace(/^::ffff:/i, "");
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0) return true; // 192.0.0.0/16
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    const norm = ip.toLowerCase();
    if (norm === "::" || norm === "::1") return true;
    if (norm.startsWith("fe80:") || norm.startsWith("fc") || norm.startsWith("fd")) return true;
    if (norm.startsWith("ff")) return true;
    return false;
  }
  return true;
};

const assertSafePublicHttpUrl = async (rawUrl: string): Promise<URL> => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Недопустимий протокол URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Облікові дані в URL заборонені");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Внутрішній хост заборонений");
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error("Локальні та приватні IP-адреси заборонені");
    }
    return parsed;
  }
  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved.length || resolved.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new Error("Домен веде на приватну або недоступну адресу");
  }
  return parsed;
};

const requireAdminAuth: express.RequestHandler = async (req, res, next) => {
  try {
    const authHeader = String(req.headers.authorization || "");
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) {
      return res.status(401).json({ error: "Потрібна авторизація адміністратора." });
    }
    const decoded = await adminAuth.verifyIdToken(match[1]);
    const email = (decoded.email || "").toLowerCase();
    if (!decoded.email_verified || !ADMIN_EMAILS.includes(email)) {
      return res.status(403).json({ error: "Доступ дозволено лише підтвердженому адміністратору." });
    }
    (req as any).adminUser = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: "Сесія адміністратора недійсна або прострочена. Увійдіть через Google повторно." });
  }
};

export async function createExpressApp() {
  const app = express();
  app.set("trust proxy", 1);

  // Security Headers Middleware
  app.use((req, res, next) => {
    const isDev = process.env.NODE_ENV !== "production";

    if (!isDev || req.path.startsWith("/api/")) {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
      res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    }

    if (!isDev) {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://apis.google.com https://oauth.telegram.org; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://t.me https://aistudio.google.com https://*.usercontent.goog https://*.google.com; object-src 'none'; base-uri 'self';"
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

  const aiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 30,
    message: "Забагато AI-запитів. Зачекайте хвилину та спробуйте ще раз.",
  });

  const chatLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 15,
    message: "Забагато запитів до чату. Спробуйте через хвилину.",
  });

  // Safe server-side endpoint for Firebase configuration
  app.get("/api/firebase-config", (_req, res) => {
    const apiKey =
      process.env.FIREBASE_API_KEY ||
      process.env.VITE_FIREBASE_API_KEY ||
      firebaseConfig.apiKey ||
      "";

    res.json({
      projectId: process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
      appId: process.env.FIREBASE_APP_ID || firebaseConfig.appId,
      apiKey,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || firebaseConfig.authDomain,
      firestoreDatabaseId:
        process.env.FIREBASE_FIRESTORE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || "(default)",
      storageBucket:
        process.env.FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket,
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || firebaseConfig.messagingSenderId,
      measurementId: firebaseConfig.measurementId || "",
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

    return res.redirect(302, "/auth");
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

  app.post("/api/sync/utr", requireAdminAuth, async (req, res) => {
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
            ? "/images/plumbing_valve_clean.jpg"
            : "/images/disc_brake_pads_clean.jpg",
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

  app.post("/api/blog/generate", requireAdminAuth, aiLimiter, async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) return res.status(500).json({ error: "GEMINI_API_KEY not configured" });

      const { GoogleGenAI } = await import("@google/genai");
      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const prompt = `
        Згенеруй цікаву SEO-статтю для блогу інтернет-магазину автотоварів та сантехніки "Autoplamb".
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

      const catLower = String(postData.category || "").toLowerCase();
      const postImageUrl = catLower.includes("сантех") || catLower.includes("опален")
        ? "/images/plumbing_faucet_clean.jpg"
        : catLower.includes("трактор") || catLower.includes("мтз") || catLower.includes("юмз")
          ? "/images/tractor_hitch_clean.jpg"
          : "/images/tools_wrench_clean.jpg";

      const { error } = await supabase.from("blog").insert({
        title: postData.title,
        excerpt: postData.excerpt,
        content: postData.content,
        author: "Редакція Autoplamb",
        category: postData.category,
        read_time: postData.read_time,
        image_url: postImageUrl,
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
  app.post("/api/ai/column-mapping", requireAdminAuth, aiLimiter, async (req, res) => {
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
            1. Product Name (SEO-назва товару / Назва товару / Назва) — MUST NOT be helper columns like "Стан назви" or "Збігів"
            2. Sale Price for website customers (Продаж / Ціна продажу / Роздрібна ціна / Ціна) — MUST NOT be Purchase Price (Закупівля / Ціна закупівлі)
            3. Purchase / Cost Price admin-only (Закупівля / Ціна закупівлі / Закупка / Собівартість / Вхідна ціна)
            4. Warehouse Storage Location admin-only (Місце / Місце на складі / Полиця / Стелаж / Комірка / Локація)
            5. Store Section / Type separating Auto Parts vs Plumbing (Розділ / Напрямок / Тип / Автотовари / Сантехніка — column whose values are like "Автотовари", "Авто", "Сантехніка")
            6. Product Category (Категорія / Категорії / Підкатегорія / Група — specific product category like "Гальмівна система", "Каналізація", "Змішувачі")
            7. Article/SKU (Артикул/Код)
            8. Brand/Manufacturer (Бренд/Виробник/Країна виробника)
            9. Stock/Quantity (Залишок/Кількість/Наявність) — MUST NOT be Warehouse Storage Location (Місце)
            10. Description (Опис/Опис для сайту) — MUST NOT be Product Name (SEO-назва товару)
            11. Image URL (Фото/Посилання на зображення)

            Return the mapping as a JSON object where the keys are "name", "price", "purchase_price", "warehouse_location", "type", "category", "article", "brand", "stock", "description", "image" and the values are the EXACT column headers from the provided data.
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
                  purchase_price: { type: Type.STRING },
                  warehouse_location: { type: Type.STRING },
                  type: { type: Type.STRING },
                  category: { type: Type.STRING },
                  article: { type: Type.STRING },
                  brand: { type: Type.STRING },
                  stock: { type: Type.STRING },
                  description: { type: Type.STRING },
                  image: { type: Type.STRING },
                },
                required: ["name", "price", "purchase_price", "warehouse_location", "type", "category", "article", "brand", "stock", "description", "image"],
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
      const typeValueRegex = /^(?:авто(?:товар\w*|запчастин\w*)?|сантех(?:нік\w*)?|auto|plumbing|запчастин\w*|авто\s*та\s*мото)$/i;
      let detectedType = "";
      for (const h of headers) {
        if (reserved.has(h)) continue;
        let nonEmpty = 0;
        let matches = 0;
        for (const row of sampleData.slice(0, 30)) {
          const val = row?.[h];
          if (val === undefined || val === null) continue;
          const s = String(val).trim();
          if (!s) continue;
          nonEmpty++;
          if (typeValueRegex.test(s) || /(?:автотовар|автозапчастин|сантехнік)/i.test(s)) matches++;
        }
        if (nonEmpty >= 2 && matches / nonEmpty >= 0.65) {
          detectedType = h;
          break;
        }
      }
      if (!detectedType) {
        detectedType = findHeader(
          [/авто.*сантех/i, /розділ/i, /напрям/i, /відділ/i, /секц/i, /^тип/i, /тип\s*товар/i, /місце\s*на\s*сайт/i, /^type$/i, /^section$/i],
          (h) => reserved.has(h) || isLocationHeader(h)
        );
      }
      const detectedCategory = findHeader(
        [/категор/i, /підкатегор/i, /category/i, /група/i, /group/i],
        (h) => reserved.has(h) || h === detectedType
      );

      const mapping = {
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
      if (resolved.startsWith(publicRoot + path.sep) && fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.isFile() && stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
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
        const safeUrl = await assertSafePublicHttpUrl(firstUrl);
        const imgResp = await axios.get(safeUrl.toString(), {
          responseType: "arraybuffer",
          timeout: 4500,
          maxContentLength: 4 * 1024 * 1024,
          maxRedirects: 0,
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
          imageStatus: `не вдалося завантажити зображення за URL (${fetchErr?.response?.status || fetchErr?.code || fetchErr?.message || "timeout"})`,
        };
      }
    }

    return { part: null, imageStatus: "невалідний формат посилання" };
  };

  // AI Photo Analysis Endpoint (Real Multimodal Gemini Vision)
  app.post("/api/ai/photos/analyze-item", requireAdminAuth, aiLimiter, async (req, res) => {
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

  const photoSearchLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 2000,
    message: "Забагато запитів пошуку фото. Зачекайте 1 хвилину.",
  });

  // In-memory server-side exclusion registry per autopilot session (avoids re-sending 10k+ URLs every request)
  const autopilotExclusionSessions = new Map<
    string,
    { urls: Set<string>; hashes: Set<string>; updatedAt: number }
  >();
  const AUTOPILOT_SESSION_TTL_MS = 6 * 60 * 60 * 1000;

  const pruneAutopilotSessions = () => {
    const now = Date.now();
    for (const [key, entry] of autopilotExclusionSessions.entries()) {
      if (now - entry.updatedAt > AUTOPILOT_SESSION_TTL_MS) {
        autopilotExclusionSessions.delete(key);
      }
    }
  };

  const getOrCreateAutopilotSession = (sessionId?: string) => {
    const cleanId = String(sessionId || "").trim().slice(0, 80);
    if (!cleanId) return null;
    pruneAutopilotSessions();
    let entry = autopilotExclusionSessions.get(cleanId);
    if (!entry) {
      entry = { urls: new Set<string>(), hashes: new Set<string>(), updatedAt: Date.now() };
      autopilotExclusionSessions.set(cleanId, entry);
    } else {
      entry.updatedAt = Date.now();
    }
    return entry;
  };

  const normalizeSourceKey = (raw: string): string =>
    String(raw || "")
      .trim()
      .replace(/#.*$/, "")
      .replace(/[?&](?:utm_[^&]+|fbclid=[^&]+|gclid=[^&]+)/gi, "")
      .toLowerCase();

  // Sync globally used source URLs and SHA-256 hashes into the server session registry
  app.post("/api/ai/photos/session/sync", requireAdminAuth, photoSearchLimiter, (req, res) => {
    try {
      const { sessionId, urls = [], hashes = [], reset = false } = req.body || {};
      const cleanId = String(sessionId || "").trim().slice(0, 80);
      if (!cleanId) {
        return res.status(400).json({ error: "sessionId is required" });
      }
      if (reset) {
        autopilotExclusionSessions.delete(cleanId);
      }
      const session = getOrCreateAutopilotSession(cleanId)!;
      if (Array.isArray(urls)) {
        for (const u of urls) {
          const norm = normalizeSourceKey(String(u || ""));
          if (norm) session.urls.add(norm);
        }
      }
      if (Array.isArray(hashes)) {
        for (const h of hashes) {
          const cleanHash = String(h || "").trim().toLowerCase();
          if (cleanHash.length >= 10) session.hashes.add(cleanHash);
        }
      }
      res.json({
        ok: true,
        urlCount: session.urls.size,
        hashCount: session.hashes.size,
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || "Failed to sync session registry" });
    }
  });

  const WEB_SEARCH_BLOCKED_HOSTS = [
    ...WATERMARK_DOMAINS,
    ...WHOLE_VEHICLE_PATTERNS,
    ...BROKEN_OR_PLACEHOLDER_PATTERNS,
    ...KNOWN_OFF_TOPIC_OR_BAD_URLS,
    "olx.ua",
    "olx.pl",
    "ozon.ru",
    "ozone.ru",
    "wildberries.ru",
    "wbstatic.net",
    "avito.ru",
    "drom.ru",
    "aliexpress",
    "alicdn.com",
    "youtube.com",
    "ytimg.com",
    "pinterest.",
    "facebook.com",
    "fbcdn.net",
    "instagram.com",
    "tiktok.com",
    "vk.com",
    "auto.ria.com",
    "ria.com",
    "drive2.",
    "unsplash.com",
    "wikimedia.org",
    "wikipedia.org",
    "freepik.com",
    "vecteezy.com",
    "pngtree.com",
    "pngwing.com",
    "cleanpng.com",
    "shutterstock.com",
    "istockphoto.com",
    "depositphotos.com",
    "dreamstime.com",
    "gettyimages.",
    "123rf.com",
    "alamy.com",
  ];

  const BAD_TITLE_OR_URL_PATTERNS = [
    /\bтест[- ]?драйв\b/i,
    /\bобзор\s+авто\b/i,
    /\bпродажа\s+авто\b/i,
    /\bкупить\s+авто\b/i,
    /\bсалон\s+авто\b/i,
    /\bwallpaper\b/i,
    /\blogo\b/i,
    /\bлоготип\b/i,
    /\bbanner\b/i,
    /\bбанер\b/i,
    /\bсхема\b/i,
    /\bчертеж\b/i,
    /\bкреслення\b/i,
    /\bdiagram\b/i,
    /\bblueprint\b/i,
    /\bwatermark\b/i,
    /\bno[-_ ]?(?:image|photo)\b/i,
    /\bнет\s+фото\b/i,
    /\bнемає\s+фото\b/i,
    /\bplaceholder\b/i,
    /\bпрайс[- ]?лист\b/i,
    /\bакція\b/i,
    /\bзнижк/i,
  ];

  const UK_SEARCH_STOPWORDS = new Set([
    "для",
    "на",
    "до",
    "від",
    "та",
    "і",
    "в",
    "у",
    "з",
    "із",
    "по",
    "під",
    "без",
    "або",
    "також",
    "шт",
    "уп",
    "мм",
    "см",
    "кг",
    "гр",
    "мл",
    "квт",
    "вольт",
    "україна",
    "украина",
    "китай",
    "польща",
    "польша",
    "оригінал",
    "оригинал",
    "новий",
    "нова",
    "нове",
    "запчастина",
    "запчасть",
    "деталь",
    "сантехніка",
    "авто",
    "автомобільна",
    "автомобільний",
    "the",
    "for",
    "with",
    "and",
    "part",
    "parts",
    "buy",
    "price",
    "купити",
    "купить",
    "ціна",
    "цена",
  ]);

  const expandCatalogAbbreviations = (raw: string): string => {
    return raw
      .replace(/\bлан\.?\b/gi, "Lanos")
      .replace(/\bлачеті\b/gi, "Lacetti")
      .replace(/\bтавр\.?\b/gi, "Таврія")
      .replace(/\bсенс\b/gi, "Sens")
      .replace(/\bнексія\b/gi, "Nexia")
      .replace(/\bавео\b/gi, "Aveo")
      .replace(/\bжигулі?\b/gi, "ВАЗ")
      .replace(/\bн\/о\b/gi, "")
      .replace(/\bс\/о\b/gi, "")
      .replace(/\bк-т\b/gi, "комплект")
      .replace(/\bр\/к\b/gi, "ремкомплект")
      .replace(/\bрк\b/gi, "ремкомплект")
      .replace(/\bпідш\.?\b/gi, "підшипник")
      .replace(/\bпер\.\s*/gi, "передній ")
      .replace(/\bзад\.\s*/gi, "задній ")
      .replace(/\bверх\.\s*/gi, "верхній ")
      .replace(/\bниж\.\s*/gi, "нижній ")
      .replace(/\bлів\.\s*/gi, "лівий ")
      .replace(/\bправ\.\s*/gi, "правий ")
      .replace(/\bзміш\.?\b/gi, "змішувач")
      .replace(/\bвер\s*\+\s*низ\b/gi, "верхній нижній")
      .replace(/\bпідвод\b/gi, "підвідний")
      .replace(/\bподвод\b/gi, "підвідний")
      .replace(/\bотвод\b/gi, "відвідний")
      .replace(/\bппр\b/gi, "поліпропілен")
      .replace(/\b(?:Україна|Польща|Китай|шт|уп|1шт|2шт|4шт)\b/gi, " ")
      .replace(/[()[\]{}|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const extractMeaningfulTokens = (text: string): string[] => {
    const normalized = text
      .toLowerCase()
      .replace(/[^a-zа-яіїєґ0-9]+/gi, " ")
      .trim();
    if (!normalized) return [];
    const tokens = normalized.split(/\s+/).filter((t) => {
      if (UK_SEARCH_STOPWORDS.has(t)) return false;
      if (/^\d+$/.test(t)) return t.length >= 2;
      return t.length >= 3;
    });
    return Array.from(new Set(tokens));
  };

  const tokenStemMatch = (token: string, haystack: string): boolean => {
    if (haystack.includes(token)) return true;
    // Basic Ukrainian/Russian stem prefix matching (first 4-5 chars for >= 5 char words)
    if (token.length >= 6) {
      const stem = token.slice(0, Math.min(token.length - 2, 6));
      if (stem.length >= 4 && haystack.includes(stem)) return true;
    } else if (token.length === 5 && !/^\d+$/.test(token)) {
      if (haystack.includes(token.slice(0, 4))) return true;
    }
    return false;
  };

  const scoreWebCandidate = (
    candidate: { url: string; title: string; width: number; height: number; domain: string },
    ctx: {
      nameTokens: string[];
      categoryTokens: string[];
      brandTokens: string[];
      articleLower: string;
      type: string;
    }
  ): number => {
    const combinedText = `${candidate.title} ${decodeURIComponentSafe(candidate.url)}`.toLowerCase();

    // Instant disqualifiers
    if (BAD_TITLE_OR_URL_PATTERNS.some((re) => re.test(combinedText))) {
      return -50;
    }

    // Domain cross-contamination penalty (plumbing item vs car part)
    if (ctx.type === "plumbing") {
      if (/(?:амортизатор|тормозн|гальмівн|стартер|генератор\s+авто|сцеплен|зчеплен|карбюратор)/i.test(combinedText)) {
        return -40;
      }
    }

    let score = 0;

    // 1. Primary name token overlap (weighted highest — first 2 tokens are usually the physical object)
    if (ctx.nameTokens.length > 0) {
      let matchedWeight = 0;
      let totalWeight = 0;
      ctx.nameTokens.forEach((tok, idx) => {
        const w = idx === 0 ? 3.2 : idx === 1 ? 2.2 : 1.2;
        totalWeight += w;
        if (tokenStemMatch(tok, combinedText)) {
          matchedWeight += w;
        }
      });
      const ratio = totalWeight > 0 ? matchedWeight / totalWeight : 0;
      score += Math.round(ratio * 65);
    }

    // 2. Exact article match is a huge signal
    if (ctx.articleLower.length >= 4 && combinedText.includes(ctx.articleLower)) {
      score += 30;
    }

    // 3. Brand match
    if (ctx.brandTokens.some((b) => tokenStemMatch(b, combinedText))) {
      score += 12;
    }

    // 4. Category match
    if (ctx.categoryTokens.some((c) => tokenStemMatch(c, combinedText))) {
      score += 10;
    }

    // 5. Resolution & clean product aspect ratio bonus
    const { width, height } = candidate;
    if (width >= 400 && height >= 400) {
      score += 10;
    } else if (width >= 280 && height >= 280) {
      score += 5;
    }
    if (width > 0 && height > 0) {
      const aspect = Math.max(width / height, height / width);
      if (aspect <= 1.35) score += 8;
      else if (aspect > 2.0) score -= 12;
    }

    // 6. Prefer reputable spare-parts/plumbing e-commerce image paths
    if (/(?:product|catalog|goods|tovar|parts|zapchast|images\/products|upload\/iblock)/i.test(candidate.url)) {
      score += 6;
    }

    return Math.min(100, Math.max(-50, score));
  };

  const decodeURIComponentSafe = (val: string): string => {
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  };

  const decodeHtmlEntities = (str: string): string =>
    str
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");

  const isCleanCandidateImageUrl = (rawUrl: string): boolean => {
    const lower = rawUrl.toLowerCase();
    if (!/^https?:\/\//i.test(rawUrl)) return false;
    if (lower.endsWith(".svg") || lower.includes(".svg?")) return false;
    if (lower.endsWith(".gif") || lower.includes(".gif?")) return false;
    if (WEB_SEARCH_BLOCKED_HOSTS.some((bad) => lower.includes(bad))) return false;
    return true;
  };

  type RawWebCandidate = {
    url: string;
    thumbUrl: string;
    title: string;
    width: number;
    height: number;
    domain: string;
    strategy: string;
  };

  // In-memory cache for raw search engine hits (15-min TTL) so repeated/similar queries return in <5ms
  const rawImageSearchCache = new Map<string, { expiresAt: number; items: RawWebCandidate[] }>();
  const RAW_IMAGE_CACHE_TTL_MS = 15 * 60 * 1000;

  const getCachedRawSearch = (key: string): RawWebCandidate[] | null => {
    const hit = rawImageSearchCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      rawImageSearchCache.delete(key);
      return null;
    }
    return hit.items;
  };

  const setCachedRawSearch = (key: string, items: RawWebCandidate[]) => {
    if (rawImageSearchCache.size > 1500) {
      const oldest = rawImageSearchCache.keys().next().value;
      if (oldest) rawImageSearchCache.delete(oldest);
    }
    rawImageSearchCache.set(key, { expiresAt: Date.now() + RAW_IMAGE_CACHE_TTL_MS, items });
  };

  // Track slow/blocked image hosts so import-web doesn't repeatedly stall on dead domains
  const hostFailureTracker = new Map<string, { fails: number; blockedUntil: number }>();
  const isHostTemporarilyBlocked = (host: string): boolean => {
    const rec = hostFailureTracker.get(host);
    if (!rec) return false;
    if (rec.blockedUntil > Date.now()) return true;
    if (rec.blockedUntil > 0 && rec.blockedUntil <= Date.now()) {
      hostFailureTracker.delete(host);
    }
    return false;
  };
  const recordHostFailure = (host: string) => {
    const prev = hostFailureTracker.get(host) || { fails: 0, blockedUntil: 0 };
    const nextFails = prev.fails + 1;
    hostFailureTracker.set(host, {
      fails: nextFails,
      blockedUntil: nextFails >= 2 ? Date.now() + 5 * 60 * 1000 : 0,
    });
  };
  const recordHostSuccess = (host: string) => {
    if (hostFailureTracker.has(host)) hostFailureTracker.delete(host);
  };

  const SEARCH_USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  ];
  let searchUaIdx = 0;
  const nextSearchHeaders = () => {
    const ua = SEARCH_USER_AGENTS[searchUaIdx % SEARCH_USER_AGENTS.length];
    searchUaIdx++;
    return {
      "User-Agent": ua,
      "Accept-Language": "uk-UA,uk;q=0.9,en-US;q=0.8,en;q=0.7",
    };
  };
  const SEARCH_BROWSER_HEADERS = nextSearchHeaders();

  // Serialized DuckDuckGo request pacer + adaptive 403 cooldown prevents burst-triggered 403s
  let ddgQueueChain: Promise<unknown> = Promise.resolve();
  let ddgLastRequestAt = 0;
  let ddgCooldownUntil = 0;
  let ddgAdaptiveGapMs = 650;
  let ddgPendingCount = 0;

  const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const enqueueDdgTask = <T,>(task: () => Promise<T>): Promise<T> => {
    ddgPendingCount++;
    const run = ddgQueueChain.then(async () => {
      try {
        const now = Date.now();
        const waitUntil = Math.max(ddgLastRequestAt + ddgAdaptiveGapMs, ddgCooldownUntil);
        if (waitUntil > now) {
          await sleepMs(waitUntil - now);
        }
        ddgLastRequestAt = Date.now();
        return await task();
      } finally {
        ddgPendingCount = Math.max(0, ddgPendingCount - 1);
      }
    });
    ddgQueueChain = run.catch(() => undefined);
    return run;
  };

  // Primary image search engine: DuckDuckGo Images with serialized pacing & automatic 403 recovery
  const queryDuckDuckGoImages = async (
    queryText: string,
    excludeSet: Set<string>,
    seenUrls: Set<string>,
    strategyLabel: string
  ): Promise<{ items: RawWebCandidate[]; rateLimited: boolean }> => {
    const cacheKey = `ddg:${queryText.toLowerCase()}`;
    let rawItems = getCachedRawSearch(cacheKey);
    let rateLimited = false;

    if (!rawItems) {
      const fetchOnce = async (): Promise<{ status: number; items: RawWebCandidate[] }> => {
        const hdrs = nextSearchHeaders();
        const tokenResp = await axios.get(
          `https://duckduckgo.com/?q=${encodeURIComponent(queryText)}&iax=images&ia=images`,
          {
            timeout: 3500,
            responseType: "text",
            validateStatus: () => true,
            headers: {
              ...hdrs,
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
          }
        );
        if (tokenResp.status === 403 || tokenResp.status === 429) {
          return { status: tokenResp.status, items: [] };
        }
        const html = String(tokenResp.data || "");
        const vqdMatch = html.match(/vqd=["']?([0-9-]+)["']?/);
        const vqd = vqdMatch?.[1];
        if (!vqd) return { status: tokenResp.status, items: [] };

        const jsonResp = await axios.get(
          `https://duckduckgo.com/i.js?l=ua-uk&o=json&q=${encodeURIComponent(queryText)}&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=1`,
          {
            timeout: 3500,
            responseType: "json",
            validateStatus: () => true,
            headers: {
              ...hdrs,
              Referer: "https://duckduckgo.com/",
              Accept: "application/json",
            },
          }
        );

        if (jsonResp.status === 403 || jsonResp.status === 429) {
          return { status: jsonResp.status, items: [] };
        }
        if (jsonResp.status < 200 || jsonResp.status >= 300) {
          return { status: jsonResp.status, items: [] };
        }

        const list: any[] = Array.isArray(jsonResp.data?.results) ? jsonResp.data.results : [];
        const parsed: RawWebCandidate[] = [];
        for (const item of list) {
          const murl = String(item?.image || "").trim();
          const turl = String(item?.thumbnail || "").trim();
          const title = String(item?.title || "").trim();
          if (!murl || !isCleanCandidateImageUrl(murl)) continue;

          const w = Number(item?.width || 0);
          const h = Number(item?.height || 0);
          if ((w > 0 && w < 220) || (h > 0 && h < 220)) continue;
          if (w > 0 && h > 0) {
            const ratio = Math.max(w / h, h / w);
            if (ratio > 2.5) continue;
          }

          let domain = "";
          try {
            domain = new URL(murl).hostname.replace(/^www\./i, "");
          } catch {
            continue;
          }

          parsed.push({
            url: murl,
            thumbUrl: turl || murl,
            title: title || queryText,
            width: w,
            height: h,
            domain,
            strategy: strategyLabel,
          });
        }
        return { status: 200, items: parsed };
      };

      const attemptResult = await enqueueDdgTask(async () => {
        const first = await fetchOnce();
        if (first.status === 403 || first.status === 429) {
          // Gentle adaptive backoff + single silent retry with rotated headers & fresh vqd
          ddgAdaptiveGapMs = Math.min(1400, ddgAdaptiveGapMs + 200);
          await sleepMs(1800);
          ddgLastRequestAt = Date.now();
          const retry = await fetchOnce();
          if (retry.status === 403 || retry.status === 429) {
            ddgCooldownUntil = Date.now() + 3500;
            return { items: [] as RawWebCandidate[], rateLimited: true };
          }
          if (retry.items.length > 0) {
            ddgAdaptiveGapMs = Math.max(650, ddgAdaptiveGapMs - 50);
          }
          return { items: retry.items, rateLimited: false };
        }
        if (first.items.length > 0) {
          ddgAdaptiveGapMs = Math.max(600, ddgAdaptiveGapMs - 25);
        }
        return { items: first.items, rateLimited: false };
      });

      rawItems = attemptResult.items;
      rateLimited = attemptResult.rateLimited;

      if (rawItems.length > 0) {
        setCachedRawSearch(cacheKey, rawItems);
      }
    }

    const filtered: RawWebCandidate[] = [];
    for (const item of rawItems) {
      if (isHostTemporarilyBlocked(item.domain)) continue;
      const normKey = normalizeSourceKey(item.url);
      if (!normKey || excludeSet.has(normKey) || seenUrls.has(normKey)) continue;
      seenUrls.add(normKey);
      filtered.push({ ...item, strategy: strategyLabel });
    }
    return { items: filtered, rateLimited };
  };

  // Secondary fallback image search engine: Bing Images (fast 3.2s timeout)
  const queryBingImages = async (
    queryText: string,
    excludeSet: Set<string>,
    seenUrls: Set<string>,
    strategyLabel: string
  ): Promise<RawWebCandidate[]> => {
    const cacheKey = `bing:${queryText.toLowerCase()}`;
    let rawItems = getCachedRawSearch(cacheKey);

    if (!rawItems) {
      const searchUrl = `https://www.bing.com/images/async?q=${encodeURIComponent(queryText)}&first=0&count=35&adlt=moderate`;
      const searchResp = await axios.get(searchUrl, {
        timeout: 3200,
        responseType: "text",
        validateStatus: () => true,
        headers: nextSearchHeaders(),
      });

      const html = searchResp.status === 200 ? String(searchResp.data || "") : "";
      rawItems = [];
      const attrRegex = /\bm="([^"]+)"/g;
      let match: RegExpExecArray | null;
      while ((match = attrRegex.exec(html)) !== null) {
        try {
          const decoded = decodeHtmlEntities(match[1]);
          if (!decoded.includes("murl")) continue;
          const meta = JSON.parse(decoded);
          const murl = String(meta.murl || "").trim();
          const turl = String(meta.turl || "").trim();
          const title = String(meta.t || "").trim();
          if (!murl || !isCleanCandidateImageUrl(murl)) continue;

          const w = Number(meta.w || 0);
          const h = Number(meta.h || 0);
          if ((w > 0 && w < 220) || (h > 0 && h < 220)) continue;
          if (w > 0 && h > 0) {
            const ratio = Math.max(w / h, h / w);
            if (ratio > 2.5) continue;
          }

          let domain = "";
          try {
            domain = new URL(murl).hostname.replace(/^www\./i, "");
          } catch {
            continue;
          }

          rawItems.push({
            url: murl,
            thumbUrl: turl || murl,
            title: title || queryText,
            width: w,
            height: h,
            domain,
            strategy: strategyLabel,
          });
        } catch {
          // skip malformed entry
        }
      }
      if (rawItems.length > 0) {
        setCachedRawSearch(cacheKey, rawItems);
      }
    }

    const results: RawWebCandidate[] = [];
    for (const item of rawItems) {
      if (isHostTemporarilyBlocked(item.domain)) continue;
      const normKey = normalizeSourceKey(item.url);
      if (!normKey || excludeSet.has(normKey) || seenUrls.has(normKey)) continue;
      seenUrls.add(normKey);
      results.push({ ...item, strategy: strategyLabel });
    }
    return results;
  };

  // Free-tier Gemini 4 Hydrogen query rewriter with strict 3.5s timeout so slow AI never stalls search
  const expandHardProductQueriesWithAI = async (params: {
    name: string;
    category: string;
    brand: string;
    article: string;
    type: string;
  }): Promise<string[]> => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return [];
    try {
      const { GoogleGenAI } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const domainLabel = params.type === "plumbing" ? "сантехніка / опалення" : "автозапчастини / автотовари";
      const aiPromise = ai.interactions.create({
        model: "gemini-4-hydrogen",
        input: `Дай 2 точні пошукові запити для пошуку чистого каталожного фото цього товару (білий фон, сама деталь, без цілого автомобіля):
Назва: "${params.name}"
Категорія: "${params.category || "—"}"
Бренд: "${params.brand || "—"}"
Артикул: "${params.article || "—"}"
Розділ: "${domainLabel}"

Поверни JSON із двома короткими запитами: 1) українською або російською для каталогів запчастин; 2) англійською для міжнародного пошуку OEM-деталі.`,
        generation_config: { thinking_level: "minimal" },
        store: false,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              queries: {
                type: "array",
                items: { type: "string" },
              },
            },
            required: ["queries"],
          },
        },
      });

      const interaction = await Promise.race([
        aiPromise,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (!interaction) return [];

      const rawText = interaction.output_text?.trim();
      if (!rawText) return [];
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed?.queries)) return [];
      return parsed.queries
        .map((q: unknown) => String(q || "").trim().slice(0, 110))
        .filter((q: string) => q.length >= 3)
        .slice(0, 2);
    } catch {
      return [];
    }
  };

  // Primary fast parallel Ukrainian catalog engine: Prom.ua structured JSON-LD Product ItemList (~500-900ms, full concurrency, zero 403)
  const queryPromCatalogImages = async (
    queryText: string,
    excludeSet: Set<string>,
    seenUrls: Set<string>,
    strategyLabel: string
  ): Promise<RawWebCandidate[]> => {
    const cacheKey = `prom:${queryText.toLowerCase()}`;
    let rawItems = getCachedRawSearch(cacheKey);

    if (!rawItems) {
      const resp = await axios.get(
        `https://prom.ua/ua/search?search_term=${encodeURIComponent(queryText)}`,
        {
          timeout: 2800,
          responseType: "text",
          validateStatus: () => true,
          headers: {
            ...nextSearchHeaders(),
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        }
      );

      rawItems = [];
      if (resp.status === 200) {
        const html = String(resp.data || "");
        const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
        let ldMatch: RegExpExecArray | null;
        while ((ldMatch = ldRegex.exec(html)) !== null) {
          const jsonText = ldMatch[1]?.trim();
          if (!jsonText || !jsonText.includes("ItemList")) continue;
          try {
            const parsed = JSON.parse(jsonText);
            const list: any[] = Array.isArray(parsed?.itemListElement) ? parsed.itemListElement : [];
            for (const entry of list) {
              const prod = entry?.item || entry;
              const title = String(prod?.name || "").trim();
              const imgField = prod?.image;
              const rawImg = Array.isArray(imgField) ? String(imgField[0] || "") : String(imgField || "");
              const cleanImg = rawImg.trim().replace(/_w\d+_h\d+_/i, "_w640_h640_");
              if (!cleanImg || !isCleanCandidateImageUrl(cleanImg)) continue;
              if (cleanImg.includes("2400x80") || cleanImg.includes("no_image")) continue;

              let domain = "";
              try {
                domain = new URL(cleanImg).hostname.replace(/^www\./i, "");
              } catch {
                continue;
              }

              rawItems.push({
                url: cleanImg,
                thumbUrl: cleanImg.replace(/_w640_h640_/i, "_w400_h400_"),
                title: title || queryText,
                width: 640,
                height: 640,
                domain,
                strategy: strategyLabel,
              });
            }
          } catch {
            // ignore malformed JSON-LD block
          }
        }
      }

      if (rawItems.length > 0) {
        setCachedRawSearch(cacheKey, rawItems);
      }
    }

    const filtered: RawWebCandidate[] = [];
    for (const item of rawItems) {
      if (isHostTemporarilyBlocked(item.domain)) continue;
      const normKey = normalizeSourceKey(item.url);
      if (!normKey || excludeSet.has(normKey) || seenUrls.has(normKey)) continue;
      seenUrls.add(normKey);
      filtered.push({ ...item, strategy: strategyLabel });
    }
    return filtered;
  };

  // Shared fast multi-engine product photo search helper (Prom.ua 100%-parallel primary + optional DDG fallback)
  const searchProductWebCandidates = async (params: {
    name?: string;
    article?: string;
    brand?: string;
    category?: string;
    query?: string;
    type?: string;
    excludeUrls?: string[];
    sessionId?: string;
    limit?: number;
    multiStrategy?: boolean;
    useAiQueryFallback?: boolean;
    minRelevance?: number;
    fastMode?: boolean;
    skipDdgFallback?: boolean;
  }) => {
    const {
      name = "",
      article = "",
      brand = "",
      category = "",
      query = "",
      type = "auto",
      excludeUrls = [],
      sessionId = "",
      limit = 8,
      multiStrategy = true,
      useAiQueryFallback = false,
      minRelevance = 0,
      fastMode = false,
      skipDdgFallback = false,
    } = params;

    const baseText = String(query || name || "").trim();
    const cleanedBase = expandCatalogAbbreviations(baseText);
    const artClean = String(article || "").trim();
    const brandClean = String(brand || "").trim();
    const catClean = String(category || "").trim();
    const extraHint = type === "plumbing" ? "сантехніка" : "автозапчастина";

    const q1Parts = [cleanedBase || baseText];
    if (!query && artClean.length >= 4 && !cleanedBase.toLowerCase().includes(artClean.toLowerCase())) {
      q1Parts.push(artClean);
    }
    if (!query && brandClean.length >= 2 && !cleanedBase.toLowerCase().includes(brandClean.toLowerCase())) {
      q1Parts.push(brandClean);
    }
    if (q1Parts.join(" ").length < 22 && !cleanedBase.toLowerCase().includes(extraHint)) {
      q1Parts.push(extraHint);
    }
    const query1 = q1Parts.join(" ").slice(0, 140);

    const excludeSet = new Set<string>();
    const session = getOrCreateAutopilotSession(sessionId);
    if (session) {
      session.urls.forEach((u) => excludeSet.add(u));
    }
    if (Array.isArray(excludeUrls)) {
      for (const u of excludeUrls) {
        const norm = normalizeSourceKey(String(u || ""));
        if (norm) excludeSet.add(norm);
      }
    }

    const scoreCtx = {
      nameTokens: extractMeaningfulTokens(cleanedBase || baseText),
      categoryTokens: extractMeaningfulTokens(catClean),
      brandTokens: extractMeaningfulTokens(brandClean),
      articleLower: artClean.toLowerCase(),
      type: String(type || "auto"),
    };

    const seenUrls = new Set<string>();
    const allScored: Array<RawWebCandidate & { relevanceScore: number }> = [];
    const queriesTried: string[] = [];
    let usedAiQueryExpansion = false;
    let hitRateLimit = false;

    const strongThreshold = Math.max(Number(minRelevance) || 0, 20);
    const decentThreshold = Math.max(Number(minRelevance) || 0, 12);
    const strongCount = () => allScored.filter((c) => c.relevanceScore >= strongThreshold).length;
    const decentCount = () => allScored.filter((c) => c.relevanceScore >= decentThreshold).length;

    const addScoredCandidates = (found: RawWebCandidate[]) => {
      for (const item of found) {
        const relevanceScore = scoreWebCandidate(item, scoreCtx);
        allScored.push({ ...item, relevanceScore });
      }
    };

    const runPromOnlyPass = async (q: string, label: string) => {
      const cleanQ = q.trim().slice(0, 140);
      if (!cleanQ || queriesTried.includes(cleanQ)) return;
      queriesTried.push(cleanQ);
      try {
        const foundProm = await queryPromCatalogImages(cleanQ, excludeSet, seenUrls, `${label}-prom`);
        addScoredCandidates(foundProm);
      } catch {
        // Silent fallback
      }
    };

    const runSearchPass = async (q: string, label: string, allowDdgFallback = true) => {
      const cleanQ = q.trim().slice(0, 140);
      if (!cleanQ || queriesTried.includes(cleanQ)) return;
      queriesTried.push(cleanQ);

      // Lane 1 (Primary): Prom.ua structured catalog — runs 100% in parallel (~0.5-1.0s, zero 403s!)
      try {
        const foundProm = await queryPromCatalogImages(cleanQ, excludeSet, seenUrls, `${label}-prom`);
        addScoredCandidates(foundProm);
      } catch {
        // Silent fallback to Lane 2
      }

      // If Prom.ua already delivered matching catalog photos, skip DDG completely for maximum speed!
      if (fastMode ? strongCount() >= 1 || decentCount() >= 2 : strongCount() >= 2 || decentCount() >= 4) {
        return;
      }

      // Lane 2 (Fallback): Paced DuckDuckGo Images (skip in fastMode if DDG queue is congested or cooling down)
      const ddgCongested = fastMode && (ddgPendingCount >= 2 || ddgCooldownUntil > Date.now());
      if (allowDdgFallback && !hitRateLimit && !ddgCongested) {
        let ddgCount = 0;
        try {
          const ddgResult = await queryDuckDuckGoImages(cleanQ, excludeSet, seenUrls, label);
          ddgCount = ddgResult.items.length;
          if (ddgResult.rateLimited) hitRateLimit = true;
          addScoredCandidates(ddgResult.items);
        } catch {
          // Silent fallback
        }

        // Lane 3 (Emergency fallback): Bing Images only in non-fast interactive mode when both Prom & DDG came up short
        if (!fastMode && ddgCount < 2 && strongCount() === 0) {
          try {
            const foundBing = await queryBingImages(cleanQ, excludeSet, seenUrls, `${label}-bing`);
            addScoredCandidates(foundBing);
          } catch {
            // Silent fallback
          }
        }
      }
    };

    if (fastMode) {
      // TURBO AUTOPILOT PATH:
      // 1) Try exact Ukrainian query on Prom.ua (~0.6-1.0s, 100% parallel, 0 DDG stall)
      await runPromOnlyPass(query1, "exact");

      // 2) If exact query had 0 strong hits (common for verbose 1C names), try concise 3-word Prom query in parallel
      if (multiStrategy && !query && strongCount() < 1) {
        const coreTokens = scoreCtx.nameTokens.slice(0, 3);
        const q2Parts = [...coreTokens];
        if (catClean && q2Parts.length < 3 && !coreTokens.some((t) => catClean.toLowerCase().includes(t))) {
          q2Parts.push(catClean.split(/[,/]/)[0].trim());
        }
        const query2 = q2Parts.join(" ").replace(/\s+/g, " ").trim();
        if (query2.length >= 4 && query2.toLowerCase() !== query1.toLowerCase()) {
          await runPromOnlyPass(query2, "broad");
        }
      }

      // 3) Only if BOTH Prom passes missed AND DDG fallback is allowed & free, try 1 quick DDG lookup
      if (!skipDdgFallback && strongCount() === 0 && decentCount() === 0 && !hitRateLimit && ddgPendingCount < 2 && ddgCooldownUntil <= Date.now()) {
        try {
          const ddgResult = await queryDuckDuckGoImages(query1, excludeSet, seenUrls, "exact");
          if (ddgResult.rateLimited) hitRateLimit = true;
          addScoredCandidates(ddgResult.items);
        } catch {
          // Silent fallback
        }
      }

      // 4) Optional AI query rewrite ONLY when explicitly enabled and everything above missed
      if (useAiQueryFallback && !query && strongCount() === 0 && decentCount() === 0) {
        const aiQueries = await expandHardProductQueriesWithAI({
          name: baseText,
          category: catClean,
          brand: brandClean,
          article: artClean,
          type: String(type || "auto"),
        });
        if (aiQueries.length > 0) {
          usedAiQueryExpansion = true;
          await runPromOnlyPass(aiQueries[0], "ai-query");
        }
      }
    } else {
      // Pass 1: Primary Ukrainian/catalog query
      await runSearchPass(query1, "exact", true);

      // Pass 2: Broadened core-noun + category query ONLY if Pass 1 didn't find usable hits
      if (multiStrategy && !query && strongCount() < 1 && decentCount() < 2) {
        const coreTokens = scoreCtx.nameTokens.slice(0, 4);
        const q2Parts = [...coreTokens];
        if (catClean && !coreTokens.some((t) => catClean.toLowerCase().includes(t))) {
          q2Parts.push(catClean.split(/[,/]/)[0].trim());
        }
        const query2 = q2Parts.join(" ").replace(/\s+/g, " ").trim();
        if (query2.length >= 4 && query2.toLowerCase() !== query1.toLowerCase()) {
          await runSearchPass(query2, "broad", !hitRateLimit);
        }
      }

      // Pass 3: Free-tier Gemini 4 Hydrogen query rewriting ONLY when both passes yielded 0 usable hits
      if (useAiQueryFallback && !query && strongCount() === 0 && decentCount() === 0) {
        const aiQueries = await expandHardProductQueriesWithAI({
          name: baseText,
          category: catClean,
          brand: brandClean,
          article: artClean,
          type: String(type || "auto"),
        });
        if (aiQueries.length > 0) {
          usedAiQueryExpansion = true;
          for (const aq of aiQueries) {
            await runSearchPass(aq, "ai-query", !hitRateLimit);
            if (strongCount() >= 1 || decentCount() >= 2) break;
          }
        }
      }
    }

    const threshold = Math.max(0, Number(minRelevance) || 0);
    const qualified = allScored
      .filter((c) => c.relevanceScore >= threshold)
      .sort((a, b) => b.relevanceScore - a.relevanceScore || b.width * b.height - a.width * a.height);

    const maxResults = Math.min(Math.max(Number(limit) || 8, 1), 16);
    const firstPass: typeof qualified = [];
    const overflow: typeof qualified = [];
    const usedDomains = new Set<string>();

    for (const c of qualified) {
      if (!usedDomains.has(c.domain)) {
        usedDomains.add(c.domain);
        firstPass.push(c);
      } else {
        overflow.push(c);
      }
    }

    return {
      candidates: [...firstPass, ...overflow].slice(0, maxResults),
      queryUsed: queriesTried[0] || query1,
      queriesTried,
      usedAiQueryExpansion,
      totalFound: qualified.length,
      hitRateLimit,
    };
  };

  // Shared fast SSRF-safe public image downloader
  const downloadPublicImageFast = async (targetUrl: string): Promise<{ buf: Buffer; contentType: string } | null> => {
    const parsedSafe = await assertSafePublicHttpUrl(targetUrl);
    const host = parsedSafe.hostname.replace(/^www\./i, "");
    if (isHostTemporarilyBlocked(host)) return null;

    let currentUrl = parsedSafe.toString();
    let imgResp: any = null;

    try {
      for (let hop = 0; hop < 3; hop++) {
        const resp = await axios.get(currentUrl, {
          responseType: "arraybuffer",
          timeout: 3200,
          maxContentLength: 5 * 1024 * 1024,
          maxRedirects: 0,
          validateStatus: (status) => status >= 200 && status < 400,
          headers: {
            "User-Agent": SEARCH_BROWSER_HEADERS["User-Agent"],
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          },
        });

        if (resp.status >= 300 && resp.status < 400 && resp.headers.location) {
          const nextResolved = new URL(String(resp.headers.location), currentUrl).toString();
          currentUrl = (await assertSafePublicHttpUrl(nextResolved)).toString();
          continue;
        }

        imgResp = resp;
        break;
      }
    } catch {
      recordHostFailure(host);
      return null;
    }

    if (!imgResp || !imgResp.data) {
      recordHostFailure(host);
      return null;
    }

    const contentType = String(imgResp.headers["content-type"] || "")
      .split(";")[0]
      .trim()
      .toLowerCase();

    if (!contentType.startsWith("image/") || contentType.includes("svg")) {
      return null;
    }

    const buf = Buffer.from(imgResp.data);
    if (buf.length < 2200) {
      return null;
    }

    recordHostSuccess(host);
    return { buf, contentType };
  };

  // Ultra-fast thumbnail downloader strictly for AI Vision inspection (~50-200ms, 3-20 KB payload, 1.8s cap).
  // Rewrites images.prom.ua / images.ua.prom.st size tags to _w320_h320_ ONLY for the Vision check (saved URL stays full-res!).
  const downloadImageForVisionFast = async (
    targetUrl: string
  ): Promise<{ buf: Buffer; contentType: string } | null> => {
    const fetchSmall = async (rawUrl: string): Promise<{ buf: Buffer; contentType: string } | null> => {
      let parsedSafe: URL;
      try {
        parsedSafe = await assertSafePublicHttpUrl(rawUrl);
      } catch {
        return null;
      }
      const host = parsedSafe.hostname.replace(/^www\./i, "");
      if (isHostTemporarilyBlocked(host)) return null;

      try {
        const resp = await axios.get(parsedSafe.toString(), {
          responseType: "arraybuffer",
          timeout: 1800,
          maxContentLength: 2 * 1024 * 1024,
          maxRedirects: 1,
          validateStatus: (status) => status >= 200 && status < 300,
          headers: {
            "User-Agent": SEARCH_BROWSER_HEADERS["User-Agent"],
            Accept: "image/webp,image/jpeg,image/png,image/*;q=0.8",
          },
        });
        const contentType = String(resp.headers["content-type"] || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (!contentType.startsWith("image/") || contentType.includes("svg")) return null;
        const buf = Buffer.from(resp.data);
        if (buf.length < 600) return null;
        recordHostSuccess(host);
        return { buf, contentType };
      } catch {
        return null;
      }
    };

    const promOptimized = /^https:\/\/images\.(?:ua\.)?prom\.(?:ua|st)\//i.test(targetUrl)
      ? targetUrl.replace(/_w\d+_h\d+_/i, "_w320_h320_")
      : targetUrl;

    if (promOptimized !== targetUrl) {
      const fastThumb = await fetchSmall(promOptimized);
      if (fastThumb) return fastThumb;
    }
    return fetchSmall(targetUrl);
  };

  // Real Web Product Photo Finder (Prom.ua parallel primary + paced DDG fallback + relevance scoring)
  app.post("/api/ai/photos/find-web", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const baseText = String(req.body?.query || req.body?.name || "").trim();
      if (!baseText) {
        return res.status(400).json({ error: "Вкажіть назву товару або пошуковий запит." });
      }

      const result = await searchProductWebCandidates(req.body || {});
      if (result.hitRateLimit && result.candidates.length === 0) {
        return res.status(429).json({
          error: "Пошукова система тимчасово обмежила запити — зачекайте кілька секунд і спробуйте знову.",
          candidates: [],
          queriesTried: result.queriesTried,
        });
      }

      return res.json({
        candidates: result.candidates,
        queryUsed: result.queryUsed,
        queriesTried: result.queriesTried,
        usedAiQueryExpansion: result.usedAiQueryExpansion,
        totalFound: result.totalFound,
      });
    } catch (error: any) {
      console.error("Web photo search failed:", error?.message || error);
      return res.status(502).json({
        error: "Не вдалося виконати пошук фото в мережі. Спробуйте ще раз або змініть запит.",
      });
    }
  });

  // Fast public e-commerce CDNs whose direct HTTPS URLs are permanent, watermark-free, and load reliably with referrerPolicy="no-referrer"
  const PROM_TRUSTED_CDN_HOSTS = new Set(["images.prom.ua", "images.ua.prom.st"]);
  const OTHER_TRUSTED_CDN_HOSTS = new Set([
    "content.rozetka.com.ua",
    "content1.rozetka.com.ua",
    "content2.rozetka.com.ua",
    "img.dok.ua",
    "cdn.exist.ua",
    "img.avto.pro",
    "cdn.27.ua",
    "static.epicentrk.ua",
    "cdn.autodoc.de",
    "elmir.ua",
  ]);

  const verifyTrustedDirectImageHead = async (targetUrl: string): Promise<boolean> => {
    try {
      const parsedSafe = await assertSafePublicHttpUrl(targetUrl);
      const host = parsedSafe.hostname.replace(/^www\./i, "").toLowerCase();
      if (isHostTemporarilyBlocked(host)) return false;
      const resp = await axios.head(parsedSafe.toString(), {
        timeout: 1800,
        maxRedirects: 2,
        validateStatus: (status) => status >= 200 && status < 400,
        headers: {
          "User-Agent": SEARCH_BROWSER_HEADERS["User-Agent"],
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
      });
      const ct = String(resp.headers["content-type"] || "").toLowerCase();
      if (resp.status >= 200 && resp.status < 300 && (!ct || (ct.startsWith("image/") && !ct.includes("svg")))) {
        recordHostSuccess(host);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const autoPickSingleProductPhoto = async (
    itemParams: {
      id?: string;
      name?: string;
      article?: string;
      brand?: string;
      category?: string;
      query?: string;
      type?: string;
      sessionId?: string;
      limit?: number;
      multiStrategy?: boolean;
      useAiQueryFallback?: boolean;
      minRelevance?: number;
      preferDirectUrl?: boolean;
      fastMode?: boolean;
      verifyWithVision?: boolean;
    }
  ) => {
    const baseText = String(itemParams.query || itemParams.name || "").trim();
    const sessionId = String(itemParams.sessionId || "").trim();
    const preferDirectUrl = itemParams.preferDirectUrl !== false;

    if (!baseText) {
      return {
        status: 400,
        body: { ok: false, reason: "Вкажіть назву товару.", triedQueries: [], duplicatesHit: 0 },
      };
    }

    const searchResult = await searchProductWebCandidates({
      ...itemParams,
      limit: Math.min(Math.max(Number(itemParams.limit) || 10, 4), 14),
    });

    if (searchResult.hitRateLimit && searchResult.candidates.length === 0) {
      return {
        status: 429,
        body: {
          ok: false,
          rateLimited: true,
          reason: "Тимчасове обмеження частоти пошуку",
          triedQueries: searchResult.queriesTried,
          duplicatesHit: 0,
        },
      };
    }

    if (searchResult.candidates.length === 0) {
      return {
        status: 200,
        body: {
          ok: false,
          reason: "Не знайдено релевантного чистого фото за назвою",
          triedQueries: searchResult.queriesTried,
          duplicatesHit: 0,
        },
      };
    }

    const session = getOrCreateAutopilotSession(sessionId);
    const shouldVerifyVision = Boolean(process.env.GEMINI_API_KEY) && itemParams.verifyWithVision !== false;
    let duplicatesHit = 0;
    let visionRejectedCount = 0;
    let visionChecksUsed = 0;

    // Pre-filter non-duplicate candidates so we can Vision-verify top 3 in ONE fast batched call (~2.5s total)
    const eligibleCandidates: Array<{
      cand: (typeof searchResult.candidates)[number];
      normUrl: string;
      host: string;
      urlHash: string;
      shortUrlHash: string;
      isTrustedDirect: boolean;
      isLiveProm: boolean;
    }> = [];

    for (const cand of searchResult.candidates.slice(0, 10)) {
      const normUrl = normalizeSourceKey(cand.url);
      if (!normUrl || (session && session.urls.has(normUrl))) {
        duplicatesHit++;
        continue;
      }
      const host = String(cand.domain || "").toLowerCase().replace(/^www\./, "");
      const urlHash = crypto.createHash("sha256").update(normUrl).digest("hex");
      const shortUrlHash = urlHash.slice(0, 24);
      const isLiveProm = PROM_TRUSTED_CDN_HOSTS.has(host) && String(cand.strategy || "").endsWith("-prom");
      const isOtherTrusted = OTHER_TRUSTED_CDN_HOSTS.has(host);
      const isTrustedDirect = Boolean(preferDirectUrl && cand.url.startsWith("https://") && (isLiveProm || isOtherTrusted));
      if (isTrustedDirect && session && (session.hashes.has(urlHash) || session.hashes.has(shortUrlHash))) {
        duplicatesHit++;
        continue;
      }
      eligibleCandidates.push({ cand, normUrl, host, urlHash, shortUrlHash, isTrustedDirect, isLiveProm });
    }

    const visionItemMeta = {
      name: String(itemParams.name || baseText),
      article: String(itemParams.article || ""),
      brand: String(itemParams.brand || ""),
      category: String(itemParams.category || ""),
      type: itemParams.type === "plumbing" ? "plumbing" : "auto",
    };

    // Single batched Gemini 3.5 Flash Lite check across top 3 candidates (~2.5s total instead of 3x sequential calls)
    const precheckedVisionMap = new Map<string, VisionPhotoInspection>();
    const preloadedBufMap = new Map<string, { buf: Buffer; contentType: string }>();

    if (shouldVerifyVision && eligibleCandidates.length > 0) {
      const toBatchCheck = eligibleCandidates.slice(0, 3);
      const batchRes = await verifyCandidatesBatchWithVision(
        visionItemMeta,
        toBatchCheck.map((e) => ({ url: e.cand.url, thumbUrl: e.cand.thumbUrl })),
        7500
      );
      for (const [u, insp] of batchRes.inspections.entries()) {
        precheckedVisionMap.set(u, insp);
        if (!insp.unverified) visionChecksUsed++;
      }
      for (const [u, dl] of batchRes.downloaded.entries()) {
        preloadedBufMap.set(u, dl);
      }
    }

    for (const entry of eligibleCandidates) {
      const { cand, normUrl, urlHash, shortUrlHash, isTrustedDirect, isLiveProm } = entry;
      if (session && session.urls.has(normUrl)) {
        duplicatesHit++;
        continue;
      }

      const preVision = precheckedVisionMap.get(cand.url);
      if (preVision && !preVision.unverified && (preVision.hasWatermark || !preVision.matchesProduct || preVision.isBroken)) {
        visionRejectedCount++;
        continue;
      }

      // Ultra-fast direct CDN path: 0 base64 bloat, 0 canvas stall, ~90-byte Firestore storage!
      if (isTrustedDirect) {
        if (session) {
          session.urls.add(normUrl);
        }

        let verified = isLiveProm || preloadedBufMap.has(cand.url);
        if (!verified) {
          verified = await verifyTrustedDirectImageHead(cand.url);
        }

        if (verified) {
          if (session) {
            session.hashes.add(urlHash);
            session.hashes.add(shortUrlHash);
          }
          return {
            status: 200,
            body: {
              ok: true,
              directUrl: cand.url,
              fastDirect: true,
              visionVerified: Boolean(preVision && !preVision.unverified),
              sha256: urlHash,
              sourceUrl: cand.url,
              domain: cand.domain,
              relevanceScore: cand.relevanceScore,
              strategy: cand.strategy,
              usedAiQueryExpansion: searchResult.usedAiQueryExpansion,
              triedQueries: searchResult.queriesTried,
            },
          };
        } else if (session) {
          session.urls.delete(normUrl);
        }
        continue;
      }

      // Standard proxy download path for non-CDN domains (reuses preloaded bytes if already downloaded for Vision)
      if (session) {
        if (session.urls.has(normUrl)) {
          duplicatesHit++;
          continue;
        }
        session.urls.add(normUrl);
      }

      let downloaded = preloadedBufMap.get(cand.url) || (await downloadPublicImageFast(cand.url));
      if (!downloaded && cand.thumbUrl && cand.thumbUrl !== cand.url && /^https?:\/\//i.test(cand.thumbUrl)) {
        downloaded = await downloadPublicImageFast(cand.thumbUrl);
      }
      if (!downloaded) {
        if (session) session.urls.delete(normUrl);
        continue;
      }

      const { buf, contentType } = downloaded;
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      const shortSha = sha256.slice(0, 24);

      if (session && (session.hashes.has(sha256) || session.hashes.has(shortSha))) {
        if (session) session.urls.delete(normUrl);
        duplicatesHit++;
        continue;
      }

      if (session) {
        session.urls.add(normUrl);
        session.hashes.add(sha256);
        session.hashes.add(shortSha);
      }

      return {
        status: 200,
        body: {
          ok: true,
          dataUrl: `data:${contentType};base64,${buf.toString("base64")}`,
          mimeType: contentType,
          bytes: buf.length,
          visionVerified: Boolean(preVision && !preVision.unverified),
          sha256,
          sourceUrl: cand.url,
          domain: cand.domain,
          relevanceScore: cand.relevanceScore,
          strategy: cand.strategy,
          usedAiQueryExpansion: searchResult.usedAiQueryExpansion,
          triedQueries: searchResult.queriesTried,
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: false,
        reason:
          visionRejectedCount > 0
            ? `Знайдені фото відхилено AI-перевіркою (${visionRejectedCount} шт з водяним знаком або не той товар)`
            : duplicatesHit > 0
            ? `Усі знайдені фото вже зайняті іншими товарами (${duplicatesHit} дублів)`
            : "Не вдалося завантажити знайдені фото з джерел",
        triedQueries: searchResult.queriesTried,
        duplicatesHit,
      },
    };
  };

  // Turbo single-round-trip autopilot endpoint: searches, deduplicates, and returns direct CDN URL or verified dataUrl
  app.post("/api/ai/photos/auto-pick", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const outcome = await autoPickSingleProductPhoto(req.body || {});
      return res.status(outcome.status).json(outcome.body);
    } catch (error: any) {
      console.error("Auto-pick photo failed:", error?.message || error);
      return res.status(502).json({
        ok: false,
        reason: "Помилка швидкого підбору фото.",
        triedQueries: [],
        duplicatesHit: 0,
      });
    }
  });

  // High-throughput batched autopilot endpoint:
  // 1) Searches up to 10 products in parallel (~1.1s)
  // 2) Runs ONE single batched Gemini 3.5 Flash Lite Vision check across ALL items' #1 candidates (~1.8s)
  //    instead of 10 separate Gemini calls per batch (8-10x faster, zero rate-limit pileup!)
  app.post("/api/ai/photos/auto-pick-batch", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 10) : [];
      const sessionId = String(req.body?.sessionId || "").trim();
      const minRelevance = Number(req.body?.minRelevance ?? 20);
      const useAiQueryFallback = Boolean(req.body?.useAiQueryFallback);
      const preferDirectUrl = req.body?.preferDirectUrl !== false;
      const fastMode = req.body?.fastMode !== false;
      const verifyWithVision = Boolean(process.env.GEMINI_API_KEY) && req.body?.verifyWithVision !== false;

      if (items.length === 0) {
        return res.status(400).json({ error: "Передайте список товарів (items)." });
      }

      const session = getOrCreateAutopilotSession(sessionId);

      // Phase 1: Parallel fast web candidate search for all items in the batch (~1.0-1.3s total)
      const searchEntries = await Promise.all(
        items.map(async (rawItem: any) => {
          const itemId = String(rawItem?.id || "");
          const item = {
            id: itemId,
            name: String(rawItem?.name || "").trim(),
            article: String(rawItem?.article || "").trim(),
            brand: String(rawItem?.brand || "").trim(),
            category: String(rawItem?.category || "").trim(),
            type: rawItem?.type === "plumbing" ? "plumbing" : "auto",
          };
          if (!item.name) {
            return { item, searchResult: null, error: "Вкажіть назву товару." };
          }
          try {
            const searchPromise = searchProductWebCandidates({
              ...item,
              sessionId,
              limit: 8,
              multiStrategy: true,
              useAiQueryFallback,
              minRelevance,
              fastMode,
              skipDdgFallback: fastMode,
            });
            const searchResult = await Promise.race([
              searchPromise,
              new Promise<null>((resolve) => setTimeout(() => resolve(null), fastMode ? 4500 : 7500)),
            ]);
            if (!searchResult) {
              return { item, searchResult: null, error: "Перевищено час очікування пошуку (можна повторити пізніше)" };
            }
            return { item, searchResult, error: null };
          } catch {
            return { item, searchResult: null, error: "Помилка пошуку фото" };
          }
        })
      );

      // Phase 2: Extract unique eligible candidates per item (avoiding cross-item collisions inside the same batch!)
      const batchClaimedUrls = new Set<string>();
      type EligibleBatchCand = {
        cand: any;
        normUrl: string;
        urlHash: string;
        shortUrlHash: string;
        isTrustedDirect: boolean;
        isLiveProm: boolean;
      };

      const itemPlans = searchEntries.map((entry) => {
        const eligible: EligibleBatchCand[] = [];
        let duplicatesHit = 0;
        if (entry.searchResult && entry.searchResult.candidates.length > 0) {
          for (const cand of entry.searchResult.candidates.slice(0, 8)) {
            const normUrl = normalizeSourceKey(cand.url);
            if (!normUrl || (session && session.urls.has(normUrl)) || batchClaimedUrls.has(normUrl)) {
              duplicatesHit++;
              continue;
            }
            const host = String(cand.domain || "").toLowerCase().replace(/^www\./, "");
            const urlHash = crypto.createHash("sha256").update(normUrl).digest("hex");
            const shortUrlHash = urlHash.slice(0, 24);
            const isLiveProm = PROM_TRUSTED_CDN_HOSTS.has(host) && String(cand.strategy || "").endsWith("-prom");
            const isOtherTrusted = OTHER_TRUSTED_CDN_HOSTS.has(host);
            const isTrustedDirect = Boolean(preferDirectUrl && cand.url.startsWith("https://") && (isLiveProm || isOtherTrusted));
            if (isTrustedDirect && session && (session.hashes.has(urlHash) || session.hashes.has(shortUrlHash))) {
              duplicatesHit++;
              continue;
            }
            if (eligible.length < 3) {
              if (eligible.length === 0) batchClaimedUrls.add(normUrl);
              eligible.push({ cand, normUrl, urlHash, shortUrlHash, isTrustedDirect, isLiveProm });
            }
          }
        }
        return { ...entry, eligible, duplicatesHit, visionRejectedCount: 0 };
      });

      // Phase 3: ONE single batched Gemini 3.5 Flash Lite call across ALL items' #1 candidates (~1.8s total!)
      const visionByKey = new Map<string, VisionPhotoInspection>();
      if (verifyWithVision) {
        const round1Entries = itemPlans
          .filter((p) => p.eligible.length > 0)
          .map((p) => ({
            id: `${p.item.id}::0`,
            imageUrl: p.eligible[0].cand.url,
            thumbUrl: p.eligible[0].cand.thumbUrl,
            item: p.item,
          }));

        if (round1Entries.length > 0) {
          const r1 = await inspectProductPhotosBatchWithVision(round1Entries, {
            checkWatermark: true,
            checkProductMatch: true,
            timeoutMs: 16000,
          });
          for (const [k, v] of r1.results.entries()) visionByKey.set(k, v);

          // Round 2 (only for items whose #1 candidate failed Vision and have a #2 candidate): ONE tiny follow-up batch!
          const round2Entries = itemPlans
            .filter((p) => {
              if (p.eligible.length < 2) return false;
              const v0 = visionByKey.get(`${p.item.id}::0`);
              return Boolean(v0 && !v0.unverified && (v0.hasWatermark || !v0.matchesProduct || v0.isBroken));
            })
            .map((p) => ({
              id: `${p.item.id}::1`,
              imageUrl: p.eligible[1].cand.url,
              thumbUrl: p.eligible[1].cand.thumbUrl,
              item: p.item,
            }));

          if (round2Entries.length > 0) {
            const r2 = await inspectProductPhotosBatchWithVision(round2Entries, {
              checkWatermark: true,
              checkProductMatch: true,
              timeoutMs: 14000,
            });
            for (const [k, v] of r2.results.entries()) visionByKey.set(k, v);
          }
        }
      }

      // Phase 4: Finalize every item quickly in parallel
      const results = await Promise.all(
        itemPlans.map(async (plan) => {
          const { item, searchResult, error, eligible } = plan;
          if (error) {
            return { id: item.id, ok: false, reason: error, triedQueries: [], duplicatesHit: 0 };
          }
          if (!searchResult || (searchResult.hitRateLimit && searchResult.candidates.length === 0)) {
            return {
              id: item.id,
              ok: false,
              rateLimited: Boolean(searchResult?.hitRateLimit),
              reason: searchResult?.hitRateLimit
                ? "Тимчасове обмеження частоти пошуку"
                : "Не знайдено релевантного чистого фото за назвою",
              triedQueries: searchResult?.queriesTried || [],
              duplicatesHit: 0,
            };
          }
          if (searchResult.candidates.length === 0) {
            return {
              id: item.id,
              ok: false,
              reason: "Не знайдено релевантного чистого фото за назвою",
              triedQueries: searchResult.queriesTried,
              duplicatesHit: 0,
            };
          }

          let duplicatesHit = plan.duplicatesHit;
          let visionRejectedCount = 0;

          for (let idx = 0; idx < eligible.length; idx++) {
            const { cand, normUrl, urlHash, shortUrlHash, isTrustedDirect, isLiveProm } = eligible[idx];
            if (session && session.urls.has(normUrl)) {
              duplicatesHit++;
              continue;
            }

            const vInsp = visionByKey.get(`${item.id}::${idx}`);
            if (vInsp && !vInsp.unverified && (vInsp.hasWatermark || !vInsp.matchesProduct || vInsp.isBroken)) {
              visionRejectedCount++;
              continue;
            }

            if (isTrustedDirect) {
              if (session) session.urls.add(normUrl);
              const verified = isLiveProm || Boolean(vInsp && !vInsp.unverified) || (await verifyTrustedDirectImageHead(cand.url));
              if (verified) {
                if (session) {
                  session.hashes.add(urlHash);
                  session.hashes.add(shortUrlHash);
                }
                return {
                  id: item.id,
                  ok: true,
                  directUrl: cand.url,
                  fastDirect: true,
                  visionVerified: Boolean(vInsp && !vInsp.unverified),
                  sha256: urlHash,
                  sourceUrl: cand.url,
                  domain: cand.domain,
                  relevanceScore: cand.relevanceScore,
                  strategy: cand.strategy,
                  usedAiQueryExpansion: searchResult.usedAiQueryExpansion,
                  triedQueries: searchResult.queriesTried,
                };
              } else if (session) {
                session.urls.delete(normUrl);
              }
              continue;
            }

            if (session) session.urls.add(normUrl);
            let downloaded = await downloadPublicImageFast(cand.url);
            if (!downloaded && cand.thumbUrl && cand.thumbUrl !== cand.url && /^https?:\/\//i.test(cand.thumbUrl)) {
              downloaded = await downloadPublicImageFast(cand.thumbUrl);
            }
            if (!downloaded) {
              if (session) session.urls.delete(normUrl);
              continue;
            }

            const { buf, contentType } = downloaded;
            const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
            const shortSha = sha256.slice(0, 24);
            if (session && (session.hashes.has(sha256) || session.hashes.has(shortSha))) {
              session.urls.delete(normUrl);
              duplicatesHit++;
              continue;
            }
            if (session) {
              session.urls.add(normUrl);
              session.hashes.add(sha256);
              session.hashes.add(shortSha);
            }
            return {
              id: item.id,
              ok: true,
              dataUrl: `data:${contentType};base64,${buf.toString("base64")}`,
              mimeType: contentType,
              bytes: buf.length,
              visionVerified: Boolean(vInsp && !vInsp.unverified),
              sha256,
              sourceUrl: cand.url,
              domain: cand.domain,
              relevanceScore: cand.relevanceScore,
              strategy: cand.strategy,
              usedAiQueryExpansion: searchResult.usedAiQueryExpansion,
              triedQueries: searchResult.queriesTried,
            };
          }

          return {
            id: item.id,
            ok: false,
            reason:
              visionRejectedCount > 0
                ? `Знайдені фото відхилено AI-перевіркою (${visionRejectedCount} шт з водяним знаком або не той товар)`
                : duplicatesHit > 0
                ? `Усі знайдені фото вже зайняті іншими товарами (${duplicatesHit} дублів)`
                : "Не вдалося завантажити знайдені фото з джерел",
            triedQueries: searchResult.queriesTried,
            duplicatesHit,
          };
        })
      );

      return res.json({ results });
    } catch (error: any) {
      console.error("Batch auto-pick failed:", error?.message || error);
      return res.status(502).json({ error: "Помилка пакетного підбору фото." });
    }
  });

  // =========================================================================
  // WATERMARK REVIEW & VERIFIED REPLACEMENT DRAFT ENDPOINT (ZERO DB WRITES!)
  // Strictly:
  //  - Finds watermarked photos (URL heuristics + real Gemini Vision inspection)
  //  - NEVER erases or crops watermarks — proposes full clean replacement OR store photo OR neutral "/images/photo-soon.svg"
  //  - Verifies BOTH article (артикул) AND vehicle/equipment model (модель), not just product title
  //  - Skips clean photos completely; returns draft proposals for admin review before publishing
  // =========================================================================
  const MODEL_TRANSLIT_MAP: Array<[RegExp, string[]]> = [
    [/\b(?:ланос|лан\.?|lanos)\b/i, ["lanos", "ланос"]],
    [/\b(?:сенс|sens)\b/i, ["sens", "сенс"]],
    [/\b(?:нексі[яї]|некси[яи]|nexia)\b/i, ["nexia", "нексія", "нексия"]],
    [/\b(?:авео|aveo)\b/i, ["aveo", "авео"]],
    [/\b(?:лачетт?і|лачетт?и|lacetti)\b/i, ["lacetti", "лачетті", "лачетти"]],
    [/\b(?:таврі[яї]|таври[яи]|тавр\.?|1102|1103|славута)\b/i, ["таврія", "таврия", "славута", "1102", "1103", "заз"]],
    [/\b(?:ваз|жигул|lada|лада|vaz)\b/i, ["ваз", "vaz", "lada", "лада"]],
    [/\b(?:газ|газель|волга|gaz|gazel)\b/i, ["газ", "газель", "волга", "gaz"]],
    [/\b(?:уаз|uaz)\b/i, ["уаз", "uaz"]],
    [/\b(?:мтз|беларус|mtz)\b/i, ["мтз", "mtz", "беларус"]],
    [/\b(?:юмз|umz)\b/i, ["юмз", "umz"]],
    [/\b(?:камаз|kamaz)\b/i, ["камаз", "kamaz"]],
    [/\b(?:зіл|зил|zil)\b/i, ["зіл", "зил", "zil"]],
    [/\b(?:маз|maz)\b/i, ["маз", "maz"]],
    [/\b(?:т-?40|т-?25|т-?150|д-?240|д-?245|д-?65|ямз)\b/i, []],
    [/\b(?:renault|рено|logan|логан|kangoo|канго|megane|меган|master|мастер)\b/i, ["renault", "рено", "logan", "kangoo", "megane", "master"]],
    [/\b(?:skoda|шкода|octavia|октавія|fabia|фабія)\b/i, ["skoda", "шкода", "octavia", "fabia"]],
    [/\b(?:opel|опель|astra|астра|vectra|вектра|vivaro|віваро)\b/i, ["opel", "опель", "astra", "vectra", "vivaro"]],
    [/\b(?:ford|форд|transit|транзит|focus|фокус)\b/i, ["ford", "форд", "transit", "focus"]],
    [/\b(?:vw|volkswagen|фольксваген|passat|пассат|golf|гольф|caddy|кадді|transporter|т4|т5)\b/i, ["vw", "volkswagen", "passat", "golf", "caddy", "transporter"]],
    [/\b(?:chevrolet|шевроле)\b/i, ["chevrolet", "шевроле"]],
    [/\b(?:daewoo|део|деу|matiz|матіз|матиз)\b/i, ["daewoo", "део", "matiz", "матіз"]],
    [/\b(?:chery|чері|amulet|амулет)\b/i, ["chery", "чері", "amulet", "амулет"]],
    [/\b(?:hyundai|хюндай|kia|кіа)\b/i, ["hyundai", "хюндай", "kia", "кіа"]],
  ];

  const extractArticleAndModel = (item: { name: string; article?: string; brand?: string; category?: string }) => {
    const rawName = String(item.name || "");
    const rawArticle = String(item.article || "").trim();
    const combined = `${rawName} ${item.brand || ""} ${item.category || ""}`;

    // 1. Explicit article OR OEM code pattern inside title (e.g., 2108-1012005, 96350547, LA282013, W914/2)
    let articleCode = rawArticle.length >= 3 ? rawArticle : "";
    if (!articleCode) {
      const oemMatch = rawName.match(/\b(?:\d{4,5}[-/]\d{4,7}(?:[-/]\d{1,3})?|[A-ZА-Я]{1,3}[- ]?\d{4,7}|\d{6,10})\b/);
      if (oemMatch) articleCode = oemMatch[0].trim();
    }

    // 2. Vehicle / tractor / plumbing model & size identifiers
    const modelTokens: string[] = [];
    const modelAlts: Array<{ label: string; variants: string[] }> = [];

    // Numeric vehicle/tractor/plumbing series (e.g. 2101..2190, 3302, 1102, МТЗ-80, Т-40, Д-240, 1/2", 3/4", 10", 20 мм, DN20)
    const codeRegex = /\b(?:21\d{2}|210\d|211\d|212\d|217\d|219\d|110[235]|330[279]|3110|2410|452|469|80|82|1221|т-?\d{2,3}|д-?\d{2,3}|dn\s?\d{2,3}|\d{1,3}\s?(?:мм|mm)|1\/2|3\/4|1\/4|3\/8|10["″]|20["″])\b/gi;
    let cm: RegExpExecArray | null;
    while ((cm = codeRegex.exec(rawName)) !== null) {
      const tok = cm[0].trim();
      if (tok.length >= 2 && !modelTokens.some((m) => m.toLowerCase() === tok.toLowerCase())) {
        modelTokens.push(tok);
        const compact = tok.toLowerCase().replace(/\s+/g, "");
        modelAlts.push({ label: tok, variants: Array.from(new Set([tok.toLowerCase(), compact, tok.toLowerCase().replace("-", "")])) });
      }
    }

    for (const [regex, variants] of MODEL_TRANSLIT_MAP) {
      const m = combined.match(regex);
      if (m) {
        const label = m[0].trim();
        if (!modelTokens.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
          modelTokens.push(label);
          modelAlts.push({
            label,
            variants: Array.from(new Set([label.toLowerCase(), ...variants])),
          });
        }
      }
    }

    return {
      articleCode,
      articleNorm: articleCode.toLowerCase().replace(/[^a-zа-яіїєґ0-9]+/gi, ""),
      modelTokens: modelTokens.slice(0, 4),
      modelAlts: modelAlts.slice(0, 4),
    };
  };

  const evaluateCandidateArticleAndModel = (
    cand: { title: string; url: string; relevanceScore: number },
    meta: ReturnType<typeof extractArticleAndModel>
  ) => {
    const haystackRaw = `${cand.title} ${decodeURIComponentSafe(cand.url)}`.toLowerCase();
    const haystackCompact = haystackRaw.replace(/[^a-zа-яіїєґ0-9]+/gi, "");

    const articleChecked = meta.articleNorm.length >= 4;
    const articleMatched = articleChecked && haystackCompact.includes(meta.articleNorm);

    const modelChecked = meta.modelAlts.length > 0;
    const matchedModels: string[] = [];
    for (const m of meta.modelAlts) {
      if (m.variants.some((v) => v.length >= 2 && (haystackRaw.includes(v) || haystackCompact.includes(v.replace(/[^a-zа-яіїєґ0-9]+/gi, ""))))) {
        matchedModels.push(m.label);
      }
    }
    const modelMatched = modelChecked && matchedModels.length > 0;

    let exactVerified = false;
    if (articleChecked && modelChecked) {
      exactVerified = articleMatched || (modelMatched && cand.relevanceScore >= 40);
    } else if (articleChecked) {
      exactVerified = articleMatched || cand.relevanceScore >= 52;
    } else if (modelChecked) {
      exactVerified = modelMatched && cand.relevanceScore >= 36;
    } else {
      exactVerified = cand.relevanceScore >= 54;
    }

    return {
      articleChecked,
      articleMatched,
      modelChecked,
      modelMatched,
      matchedModels,
      exactVerified,
    };
  };

  const FAST_VISION_MODEL = "gemini-3.5-flash-lite";

  type VisionPhotoInspection = {
    issueType: "ok" | "watermark" | "mismatch" | "both" | "broken";
    hasWatermark: boolean;
    matchesProduct: boolean;
    isBroken: boolean;
    source: "url" | "vision" | "manual" | "none";
    reason: string;
    detectedText?: string;
    whatIsShown?: string;
    unverified?: boolean;
    errorMessage?: string;
  };

  type VisionProductMeta = {
    name: string;
    article?: string;
    brand?: string;
    category?: string;
    type?: string;
  };

  const visionInspectionCache = new Map<string, { value: VisionPhotoInspection; expiresAt: number }>();

  const buildVisionCacheKey = (
    cleanUrl: string,
    itemName: string,
    checkWatermark: boolean,
    checkProductMatch: boolean
  ) => `${cleanUrl}::${(itemName || "").toLowerCase().slice(0, 90)}::${checkWatermark ? 1 : 0}${checkProductMatch ? 1 : 0}`;

  const saveVisionCache = (cacheKey: string, val: VisionPhotoInspection): VisionPhotoInspection => {
    if (val.unverified) return val;
    if (visionInspectionCache.size > 3000) {
      const firstKey = visionInspectionCache.keys().next().value;
      if (firstKey) visionInspectionCache.delete(firstKey);
    }
    visionInspectionCache.set(cacheKey, { value: val, expiresAt: Date.now() + 30 * 60 * 1000 });
    return val;
  };

  const loadLocalPublicImage = (localPath: string): { buf: Buffer; contentType: string } | null => {
    try {
      const cleanRel = localPath.split("?")[0].split("#")[0].replace(/^\/+/, "");
      if (!cleanRel.startsWith("images/") || cleanRel.includes("..")) return null;
      const publicRoot = path.resolve(process.cwd(), "public");
      const absPath = path.resolve(publicRoot, cleanRel);
      if (!absPath.startsWith(publicRoot) || !fs.existsSync(absPath)) return null;
      const ext = path.extname(absPath).toLowerCase();
      if (ext === ".svg") return null;
      const contentType =
        ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      const buf = fs.readFileSync(absPath);
      if (buf.length < 512 || buf.length > 4 * 1024 * 1024) return null;
      return { buf, contentType };
    } catch {
      return null;
    }
  };

  const checkDeterministicUrlIssues = (
    cleanUrl: string,
    checkWatermark: boolean
  ): VisionPhotoInspection | null => {
    if (!cleanUrl) {
      return {
        issueType: "broken",
        hasWatermark: false,
        matchesProduct: false,
        isBroken: true,
        source: "url",
        reason: "У товару відсутнє фото",
      };
    }
    if (cleanUrl === "/images/photo-soon.svg" || cleanUrl.endsWith("/images/photo-soon.svg")) {
      return {
        issueType: "ok",
        hasWatermark: false,
        matchesProduct: true,
        isBroken: false,
        source: "none",
        reason: "",
      };
    }
    if (checkWatermark) {
      const lowerUrl = cleanUrl.toLowerCase();
      const wmDomain = WATERMARK_DOMAINS.find((d) => lowerUrl.includes(d));
      if (wmDomain) {
        return {
          issueType: "watermark",
          hasWatermark: true,
          matchesProduct: true,
          isBroken: false,
          source: "url",
          reason: `Джерело з водяним знаком або маркетплейсом (${wmDomain})`,
        };
      }
      if (/watermark|wm_|logo_overlay|olx-watermark|olx\.ua|olx\.pl|avito\.ru|ria\.com|all\.biz|flagma|ozon\.ru|wildberries/i.test(lowerUrl)) {
        return {
          issueType: "watermark",
          hasWatermark: true,
          matchesProduct: true,
          isBroken: false,
          source: "url",
          reason: "URL вказує на зображення з водяним знаком або чужим маркетплейсом",
        };
      }
    }
    return null;
  };

  // Global server-side concurrency guard for Gemini Vision calls (max 2 concurrent calls + shared cooldown on 429/timeout)
  const MAX_CONCURRENT_VISION_CALLS = 2;
  let activeVisionCalls = 0;
  const visionWaitQueue: Array<() => void> = [];
  let visionCooldownUntil = 0;

  const noteVisionBackoff = (ms: number) => {
    visionCooldownUntil = Math.max(visionCooldownUntil, Date.now() + ms);
  };

  const withVisionSlot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (activeVisionCalls >= MAX_CONCURRENT_VISION_CALLS) {
      await new Promise<void>((resolve) => visionWaitQueue.push(resolve));
    }
    activeVisionCalls++;
    try {
      const waitMs = visionCooldownUntil - Date.now();
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, Math.min(waitMs, 6000)));
      }
      return await fn();
    } finally {
      activeVisionCalls--;
      const next = visionWaitQueue.shift();
      if (next) next();
    }
  };

  let cachedVisionAiClient: any = null;
  let cachedVisionAiKey = "";

  const getVisionAiClient = async (apiKey: string) => {
    if (cachedVisionAiClient && cachedVisionAiKey === apiKey) return cachedVisionAiClient;
    const { GoogleGenAI } = await import("@google/genai");
    cachedVisionAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedVisionAiKey = apiKey;
    return cachedVisionAiClient;
  };

  const parseInlineDataImageUrl = (dataUrl: string): { buf: Buffer; contentType: string } | null => {
    const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!m) return null;
    try {
      const buf = Buffer.from(m[2], "base64");
      if (buf.length < 400 || buf.length > 3 * 1024 * 1024) return null;
      const ct = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
      return { buf, contentType: ct };
    } catch {
      return null;
    }
  };

  const parseVisionItemDecision = (
    parsed: any,
    cleanUrl: string,
    checkWatermark: boolean,
    checkProductMatch: boolean
  ): VisionPhotoInspection => {
    const st = String(parsed?.st || "ok").toLowerCase().trim();
    const isBroken = st === "brk";
    const hasWm = checkWatermark && !cleanUrl.startsWith("/images/") && (st === "wm" || st === "both");
    const isMismatch = checkProductMatch && (st === "mis" || st === "both");
    const detText = String(parsed?.txt || "").trim();
    const whatIsShown = String(parsed?.w || "").trim();

    let issueType: VisionPhotoInspection["issueType"] = "ok";
    if (isBroken) issueType = "broken";
    else if (hasWm && isMismatch) issueType = "both";
    else if (hasWm) issueType = "watermark";
    else if (isMismatch) issueType = "mismatch";

    let reason = "";
    if (issueType === "both") {
      reason = `І водяний знак${detText ? ` («${detText}»)` : ""}, і невідповідне фото${whatIsShown ? ` (на фото: ${whatIsShown})` : ""}`;
    } else if (issueType === "watermark") {
      reason = detText
        ? `Водяний знак або логотип: «${detText}»`
        : "AI Vision виявив водяний знак або напис стороннього магазину";
    } else if (issueType === "mismatch") {
      reason = whatIsShown
        ? `Картинка не та — на фото: ${whatIsShown}`
        : "Фото не відповідає назві та типу товару";
    } else if (issueType === "broken") {
      reason = "Порожнє або пошкоджене фото / заглушка";
    }

    return {
      issueType,
      hasWatermark: hasWm,
      matchesProduct: !isMismatch && !isBroken,
      isBroken,
      source: issueType === "ok" ? "none" : "vision",
      reason,
      detectedText: detText || undefined,
      whatIsShown: whatIsShown || undefined,
    };
  };

  // Ultra-fast batched Gemini 3.5 Flash Lite Vision inspector:
  // - Compact JSON schema (~600 chars / ~1.7-2.2s per batch instead of 4000 chars!)
  // - Deduplicates shared URLs + splits large-byte batches into parallel sub-calls (<= 5 distinct imgs / <= 1.8 MB)
  // - Resilient 20s timeout with automatic 1-shot retry on transient Gemini jitter
  async function inspectProductPhotosBatchWithVision(
    entries: Array<{
      id: string;
      imageUrl: string;
      thumbUrl?: string;
      item: VisionProductMeta;
      preloadedImage?: { buf: Buffer; contentType: string } | null;
    }>,
    opts: {
      checkWatermark?: boolean;
      checkProductMatch?: boolean;
      timeoutMs?: number;
    } = {}
  ): Promise<{
    results: Map<string, VisionPhotoInspection>;
    downloaded: Map<string, { buf: Buffer; contentType: string }>;
    visionError?: string;
  }> {
    const checkWatermark = opts.checkWatermark !== false;
    const checkProductMatch = opts.checkProductMatch !== false;
    const timeoutMs = Math.max(opts.timeoutMs ?? 20000, 12000);
    const results = new Map<string, VisionPhotoInspection>();
    const downloaded = new Map<string, { buf: Buffer; contentType: string }>();

    if (entries.length === 0) return { results, downloaded };

    type PendingVisionItem = {
      id: string;
      cleanUrl: string;
      thumbUrl?: string;
      cacheKey: string;
      item: VisionProductMeta;
      preloadedImage?: { buf: Buffer; contentType: string } | null;
    };

    const pendingToInspect: PendingVisionItem[] = [];

    for (const entry of entries) {
      const cleanUrl = String(entry.imageUrl || "").trim();
      const cacheKey = buildVisionCacheKey(cleanUrl, entry.item.name, checkWatermark, checkProductMatch);
      const cached = visionInspectionCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        results.set(entry.id, cached.value);
        continue;
      }

      const deterministic = checkDeterministicUrlIssues(cleanUrl, checkWatermark);
      if (deterministic) {
        results.set(entry.id, saveVisionCache(cacheKey, deterministic));
        continue;
      }

      if (cleanUrl.startsWith("/images/") && !checkProductMatch) {
        results.set(
          entry.id,
          saveVisionCache(cacheKey, {
            issueType: "ok",
            hasWatermark: false,
            matchesProduct: true,
            isBroken: false,
            source: "none",
            reason: "",
          })
        );
        continue;
      }

      pendingToInspect.push({
        id: entry.id,
        cleanUrl,
        thumbUrl: entry.thumbUrl,
        cacheKey,
        item: entry.item,
        preloadedImage: entry.preloadedImage,
      });
    }

    if (pendingToInspect.length === 0) return { results, downloaded };

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      for (const p of pendingToInspect) {
        results.set(p.id, {
          issueType: "ok",
          hasWatermark: false,
          matchesProduct: true,
          isBroken: false,
          source: "none",
          reason: "",
          unverified: true,
          errorMessage: "GEMINI_API_KEY не налаштовано на сервері",
        });
      }
      return { results, downloaded, visionError: "GEMINI_API_KEY не налаштовано на сервері" };
    }

    // Deduplicate image loads/downloads by cleanUrl
    const uniqueUrlPayloads = new Map<string, { buf: Buffer; contentType: string } | null>();
    const urlsToFetch = new Map<string, { thumbUrl?: string; preloaded?: { buf: Buffer; contentType: string } | null }>();
    for (const p of pendingToInspect) {
      if (!urlsToFetch.has(p.cleanUrl)) {
        urlsToFetch.set(p.cleanUrl, { thumbUrl: p.thumbUrl, preloaded: p.preloadedImage });
      }
    }

    await Promise.all(
      Array.from(urlsToFetch.entries()).map(async ([url, meta]) => {
        if (meta.preloaded) {
          uniqueUrlPayloads.set(url, meta.preloaded);
          downloaded.set(url, meta.preloaded);
          return;
        }
        if (url.startsWith("data:image/")) {
          const parsedInline = parseInlineDataImageUrl(url);
          uniqueUrlPayloads.set(url, parsedInline);
          if (parsedInline) downloaded.set(url, parsedInline);
          return;
        }
        if (url.startsWith("/images/")) {
          const localImg = loadLocalPublicImage(url);
          uniqueUrlPayloads.set(url, localImg);
          if (localImg) downloaded.set(url, localImg);
          return;
        }
        if (/^https?:\/\//i.test(url)) {
          let dl = await downloadImageForVisionFast(url);
          if (!dl && meta.thumbUrl && meta.thumbUrl !== url && /^https?:\/\//i.test(meta.thumbUrl)) {
            dl = await downloadImageForVisionFast(meta.thumbUrl);
          }
          uniqueUrlPayloads.set(url, dl);
          if (dl) downloaded.set(url, dl);
          return;
        }
        uniqueUrlPayloads.set(url, null);
      })
    );

    const readyForAi: PendingVisionItem[] = [];
    for (const p of pendingToInspect) {
      const payload = uniqueUrlPayloads.get(p.cleanUrl) || null;
      if (!payload) {
        if (/^https?:\/\//i.test(p.cleanUrl)) {
          results.set(
            p.id,
            saveVisionCache(p.cacheKey, {
              issueType: "broken",
              hasWatermark: false,
              matchesProduct: false,
              isBroken: true,
              source: "url",
              reason: "Фото не відкривається (помилка завантаження або бите посилання)",
            })
          );
        } else {
          results.set(
            p.id,
            saveVisionCache(p.cacheKey, {
              issueType: "ok",
              hasWatermark: false,
              matchesProduct: true,
              isBroken: false,
              source: "none",
              reason: "",
            })
          );
        }
      } else {
        readyForAi.push(p);
      }
    }

    if (readyForAi.length === 0) return { results, downloaded };

    // Partition into compact payload sub-batches:
    // Keep up to 10 small thumbnails (~15 KB each = 150 KB) in ONE Gemini call (halves API RPM!),
    // and only split when total bytes exceed 1.6 MB (e.g., large local photos) or > 10 distinct images.
    const subBatches: PendingVisionItem[][] = [];
    let currentBatch: PendingVisionItem[] = [];
    let currentUrls = new Set<string>();
    let currentBytes = 0;

    for (const p of readyForAi) {
      const payload = uniqueUrlPayloads.get(p.cleanUrl)!;
      const isNewUrl = !currentUrls.has(p.cleanUrl);
      const nextBytes = currentBytes + (isNewUrl ? payload.buf.length : 0);
      const nextDistinct = currentUrls.size + (isNewUrl ? 1 : 0);

      if (currentBatch.length > 0 && ((isNewUrl && (nextDistinct > 10 || nextBytes > 1_600_000)) || currentBatch.length >= 12)) {
        subBatches.push(currentBatch);
        currentBatch = [];
        currentUrls = new Set<string>();
        currentBytes = 0;
      }

      currentBatch.push(p);
      if (!currentUrls.has(p.cleanUrl)) {
        currentUrls.add(p.cleanUrl);
        currentBytes += payload.buf.length;
      }
    }
    if (currentBatch.length > 0) subBatches.push(currentBatch);

    const ai = await getVisionAiClient(apiKey);
    let lastError: string | undefined;

    const runSubBatch = async (group: PendingVisionItem[]): Promise<void> => {
      const imageUrlToIndex = new Map<string, number>();
      const inputParts: Array<
        | { type: "text"; text: string }
        | { type: "image"; mime_type: string; data: string }
      > = [];

      for (const p of group) {
        if (!imageUrlToIndex.has(p.cleanUrl)) {
          const idx = imageUrlToIndex.size + 1;
          imageUrlToIndex.set(p.cleanUrl, idx);
          const payload = uniqueUrlPayloads.get(p.cleanUrl)!;
          inputParts.push({ type: "text", text: `#${idx}:` });
          inputParts.push({
            type: "image",
            mime_type: payload.contentType,
            data: payload.buf.toString("base64"),
          });
        }
      }

      const itemLines = group
        .map((p) => {
          const photoNum = imageUrlToIndex.get(p.cleanUrl)!;
          const expanded = expandCatalogAbbreviations(p.item.name || "");
          const title = expanded !== p.item.name ? `${p.item.name} (${expanded})` : p.item.name;
          const sect = p.item.type === "plumbing" ? "Сантехніка" : "Авто/Трактор";
          return `#${photoNum}|id=${p.id}|"${title}"${p.item.category ? `|${p.item.category}` : ""}|${sect}`;
        })
        .join("\n");

      const promptText = `Контролер якості фото AutoPlumb. Перевір кожен товар за його фото #N:
${itemLines}
st: ok=добре, wm=водяний знак/логотип чужого сайту/телефон/банер (НЕ заводське клеймо виробника), mis=картинка не та (інша деталь, набір ключів замість фільтра, ціле авто замість деталі, сантехніка замість авто чи навпаки), both=і знак і не та, brk=порожнє/заглушка/сміття.
w=що реально на фото (2-4 слова укр, тільки якщо mis/both, інакше ""). txt=текст водяного знаку (тільки якщо wm/both, інакше ""). Поверни JSON {"r":[...]} для всіх ${group.length} id.`;

      inputParts.push({ type: "text", text: promptText });

      const attemptOnce = async (
        perAttemptTimeoutMs: number
      ): Promise<{ text: string | null; timedOut: boolean; statusText?: string }> => {
        return withVisionSlot(async () => {
          const TIMEOUT_SENTINEL = Symbol("vision_timeout");
          const visionPromise = ai.interactions.create({
            model: FAST_VISION_MODEL,
            input: inputParts,
            generation_config: { thinking_level: "minimal", max_output_tokens: 1400 },
            store: false,
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: {
                type: "object",
                properties: {
                  r: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        st: { type: "string", enum: ["ok", "wm", "mis", "both", "brk"] },
                        w: { type: "string" },
                        txt: { type: "string" },
                      },
                      required: ["id", "st", "w", "txt"],
                    },
                  },
                },
                required: ["r"],
              },
            },
          });

          const raced: any = await Promise.race([
            visionPromise,
            new Promise<symbol>((resolve) => setTimeout(() => resolve(TIMEOUT_SENTINEL), perAttemptTimeoutMs)),
          ]);
          if (raced === TIMEOUT_SENTINEL) {
            return { text: null, timedOut: true };
          }
          const txt = raced?.output_text ? String(raced.output_text).trim() : "";
          return { text: txt || null, timedOut: false, statusText: String(raced?.status || "") };
        });
      };

      let outputText: string | null = null;
      let attemptErr: string | null = null;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const out = await attemptOnce(attempt === 0 ? timeoutMs : Math.max(timeoutMs, 22000));
          if (out.text) {
            outputText = out.text;
            attemptErr = null;
            break;
          }
          if (out.timedOut) {
            noteVisionBackoff(2500);
            attemptErr = "AI Vision тимчасово перевантажений (таймаут) — пауза та повтор...";
          } else {
            attemptErr = `AI Vision повернув порожню відповідь (${out.statusText || "filtered"})`;
          }
        } catch (err: any) {
          const rawMsg = String(err?.message || "Помилка AI Vision API").slice(0, 180);
          if (/429|rate|quota|resource_exhausted|503|unavailable/i.test(rawMsg)) {
            noteVisionBackoff(4500);
            attemptErr = "Тимчасовий ліміт запитів AI Vision — коротка пауза...";
          } else {
            attemptErr = rawMsg;
          }
          console.warn(`Batch Vision attempt ${attempt + 1} failed:`, rawMsg);
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }

      if (!outputText) {
        const msg = attemptErr || "AI Vision тимчасово недоступний. Спробуйте ще раз.";
        lastError = msg;
        for (const p of group) {
          results.set(p.id, {
            issueType: "ok",
            hasWatermark: false,
            matchesProduct: true,
            isBroken: false,
            source: "none",
            reason: "",
            unverified: true,
            errorMessage: msg,
          });
        }
        return;
      }

      try {
        const parsedRoot = JSON.parse(outputText);
        const rows = Array.isArray(parsedRoot?.r) ? parsedRoot.r : Array.isArray(parsedRoot?.results) ? parsedRoot.results : [];
        const rowById = new Map<string, any>();
        for (const row of rows) {
          if (row && row.id != null) rowById.set(String(row.id), row);
        }

        for (const p of group) {
          const row = rowById.get(p.id);
          if (!row) {
            results.set(p.id, {
              issueType: "ok",
              hasWatermark: false,
              matchesProduct: true,
              isBroken: false,
              source: "none",
              reason: "",
              unverified: true,
            });
            continue;
          }
          const decision = parseVisionItemDecision(row, p.cleanUrl, checkWatermark, checkProductMatch);
          results.set(p.id, saveVisionCache(p.cacheKey, decision));
        }
      } catch (parseErr: any) {
        const msg = `Некоректна відповідь AI Vision: ${String(parseErr?.message || "").slice(0, 80)}`;
        lastError = msg;
        for (const p of group) {
          results.set(p.id, {
            issueType: "ok",
            hasWatermark: false,
            matchesProduct: true,
            isBroken: false,
            source: "none",
            reason: "",
            unverified: true,
            errorMessage: msg,
          });
        }
      }
    };

    await Promise.all(subBatches.map((g) => runSubBatch(g)));

    return { results, downloaded, visionError: lastError };
  }

  async function verifyCandidatesBatchWithVision(
    item: VisionProductMeta,
    candidates: Array<{ url: string; thumbUrl?: string }>,
    timeoutMs = 16000
  ): Promise<{
    inspections: Map<string, VisionPhotoInspection>;
    downloaded: Map<string, { buf: Buffer; contentType: string }>;
    visionError?: string;
  }> {
    const uniqueCandidates = candidates.slice(0, 3);
    const { results, downloaded, visionError } = await inspectProductPhotosBatchWithVision(
      uniqueCandidates.map((c) => ({
        id: c.url,
        imageUrl: c.url,
        thumbUrl: c.thumbUrl,
        item,
      })),
      { checkWatermark: true, checkProductMatch: true, timeoutMs }
    );
    return { inspections: results, downloaded, visionError };
  }

  app.post("/api/ai/photos/watermark-review-batch", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 12) : [];
      const sessionId = String(req.body?.sessionId || "").trim();
      const useVisionCheck = req.body?.useVisionCheck !== false;
      const forcePrepareDraft = Boolean(req.body?.forcePrepareDraft);
      const checkMode: "both" | "watermark" | "mismatch" =
        req.body?.checkMode === "watermark" || req.body?.checkMode === "mismatch"
          ? req.body.checkMode
          : "both";
      const maxDrafts = Math.min(Math.max(Number(req.body?.maxDrafts) || 5, 1), 12);

      if (items.length === 0) {
        return res.status(400).json({ error: "Передайте список товарів (items) для перевірки фото." });
      }

      const normalizedItems = items.map((rawItem: any) => {
        const manualFlagReason =
          rawItem?.manualFlagReason === "watermark" ||
          rawItem?.manualFlagReason === "mismatch" ||
          rawItem?.manualFlagReason === "broken" ||
          rawItem?.manualFlagReason === "needs_check"
            ? (rawItem.manualFlagReason as "watermark" | "mismatch" | "broken" | "needs_check")
            : rawItem?.manualWatermarkFlag
            ? ("watermark" as const)
            : null;
        return {
          id: String(rawItem?.id || ""),
          name: String(rawItem?.name || "").trim(),
          article: String(rawItem?.article || "").trim(),
          brand: String(rawItem?.brand || "").trim(),
          category: String(rawItem?.category || "").trim(),
          type: rawItem?.type === "plumbing" ? "plumbing" : "auto",
          currentImageUrl: String(rawItem?.currentImageUrl || "").trim(),
          manualFlagReason,
        };
      });

      const inspectionsById = new Map<string, VisionPhotoInspection>();
      const itemsForVision: typeof normalizedItems = [];

      const reasonMap: Record<string, { type: VisionPhotoInspection["issueType"]; text: string }> = {
        watermark: { type: "watermark", text: "Позначено адміністратором вручну: «Водяний знак»" },
        mismatch: { type: "mismatch", text: "Позначено адміністратором вручну: «Не відповідає товару»" },
        broken: { type: "broken", text: "Позначено адміністратором вручну: «Не відкривається»" },
        needs_check: { type: "mismatch", text: "Позначено адміністратором вручну: «Потрібно звірити»" },
      };

      for (const item of normalizedItems) {
        if (forcePrepareDraft || item.manualFlagReason) {
          const mapped = item.manualFlagReason ? reasonMap[item.manualFlagReason] : null;
          inspectionsById.set(item.id, {
            issueType: mapped ? mapped.type : "watermark",
            hasWatermark: mapped ? mapped.type === "watermark" : true,
            matchesProduct: mapped ? mapped.type !== "mismatch" && mapped.type !== "broken" : true,
            isBroken: mapped ? mapped.type === "broken" : false,
            source: "manual",
            reason: mapped ? mapped.text : "Вибрано вручну для заміни фото",
          });
        } else {
          itemsForVision.push(item);
        }
      }

      // 1. Inspect ALL non-manual items in ONE fast batched Gemini 3.5 Flash Lite call (~2.5-3.8s total!)
      let visionError: string | undefined;
      if (itemsForVision.length > 0) {
        const batchVision = await inspectProductPhotosBatchWithVision(
          itemsForVision.map((item) => ({
            id: item.id,
            imageUrl: item.currentImageUrl,
            item,
          })),
          {
            checkWatermark: checkMode !== "mismatch",
            checkProductMatch: useVisionCheck && checkMode !== "watermark",
            timeoutMs: 20000,
          }
        );
        visionError = batchVision.visionError;
        for (const [id, insp] of batchVision.results.entries()) {
          inspectionsById.set(id, insp);
        }
      }

      const skippedCleanIds: string[] = [];
      const unverifiedIds: string[] = [];
      const badItems: Array<{ item: (typeof normalizedItems)[number]; inspection: VisionPhotoInspection }> = [];

      for (const item of normalizedItems) {
        const insp = inspectionsById.get(item.id);
        if (!insp || insp.unverified) {
          unverifiedIds.push(item.id);
        } else if (insp.issueType === "ok") {
          skippedCleanIds.push(item.id);
        } else {
          badItems.push({ item, inspection: insp });
        }
      }

      // 2. For confirmed problematic photos (up to maxDrafts), search Prom.ua in parallel (fast, no DDG queue stall!)
      const toPrepare = badItems.slice(0, maxDrafts);
      const searchPlans = await Promise.all(
        toPrepare.map(async ({ item, inspection }) => {
          const meta = extractArticleAndModel(item);
          const searchResult = await searchProductWebCandidates({
            name: item.name,
            article: meta.articleCode || item.article,
            brand: item.brand,
            category: item.category,
            type: item.type,
            sessionId,
            limit: 6,
            multiStrategy: true,
            useAiQueryFallback: false,
            minRelevance: 22,
            fastMode: true,
            skipDdgFallback: true,
          });

          const evaluatedCandidates = searchResult.candidates
            .filter((c) => c.url !== item.currentImageUrl && !WATERMARK_DOMAINS.some((d) => c.url.toLowerCase().includes(d)))
            .map((c) => {
              const verification = evaluateCandidateArticleAndModel(c, meta);
              return {
                url: c.url,
                thumbUrl: c.thumbUrl || c.url,
                title: c.title,
                domain: c.domain,
                relevanceScore: c.relevanceScore,
                ...verification,
              };
            })
            .sort((a, b) => {
              if (a.exactVerified !== b.exactVerified) return a.exactVerified ? -1 : 1;
              if (a.articleMatched !== b.articleMatched) return a.articleMatched ? -1 : 1;
              if (a.modelMatched !== b.modelMatched) return a.modelMatched ? -1 : 1;
              return b.relevanceScore - a.relevanceScore;
            });

          return {
            item,
            inspection,
            meta,
            searchResult,
            evaluatedCandidates,
            candidatesToCheck: evaluatedCandidates.slice(0, 2),
          };
        })
      );

      // 3. Visually verify ALL replacement candidates across ALL bad items in ONE SINGLE Flash Lite call (~1.8s total!)
      const replacementVisionMap = new Map<string, VisionPhotoInspection>();
      if (useVisionCheck && process.env.GEMINI_API_KEY) {
        const allCandidateEntries: Array<{
          id: string;
          imageUrl: string;
          thumbUrl?: string;
          item: VisionProductMeta;
        }> = [];

        for (const plan of searchPlans) {
          for (let ci = 0; ci < plan.candidatesToCheck.length; ci++) {
            const cand = plan.candidatesToCheck[ci];
            allCandidateEntries.push({
              id: `${plan.item.id}::cand::${ci}`,
              imageUrl: cand.url,
              thumbUrl: cand.thumbUrl,
              item: plan.item,
            });
          }
        }

        // Chunk at 10 images per Gemini call (in parallel if >10) so every call stays ~1.8s
        const visionChunks: (typeof allCandidateEntries)[] = [];
        for (let k = 0; k < allCandidateEntries.length; k += 10) {
          visionChunks.push(allCandidateEntries.slice(k, k + 10));
        }
        await Promise.all(
          visionChunks.map(async (vChunk) => {
            const resBatch = await inspectProductPhotosBatchWithVision(vChunk, {
              checkWatermark: true,
              checkProductMatch: true,
              timeoutMs: 18000,
            });
            for (const [k, v] of resBatch.results.entries()) {
              replacementVisionMap.set(k, v);
            }
          })
        );
      }

      const drafts = searchPlans.map(({ item, inspection, meta, searchResult, evaluatedCandidates, candidatesToCheck }) => {
        let bestVerified: (typeof evaluatedCandidates)[number] | null = null;
        const cleanAlternatives: typeof evaluatedCandidates = [];

        if (useVisionCheck && process.env.GEMINI_API_KEY && candidatesToCheck.length > 0) {
          for (let ci = 0; ci < candidatesToCheck.length; ci++) {
            const cand = candidatesToCheck[ci];
            const v = replacementVisionMap.get(`${item.id}::cand::${ci}`);
            const isClean = Boolean(v && !v.unverified && !v.hasWatermark && v.matchesProduct && !v.isBroken);
            if (isClean) {
              cleanAlternatives.push(cand);
              if (!bestVerified && cand.exactVerified) {
                bestVerified = cand;
              }
            }
          }
          if (!bestVerified && cleanAlternatives.length > 0 && cleanAlternatives[0].relevanceScore >= 38) {
            bestVerified = cleanAlternatives[0];
          }
        } else {
          bestVerified = evaluatedCandidates.find((c) => c.exactVerified) || null;
          cleanAlternatives.push(...evaluatedCandidates.slice(0, 5));
        }

        return {
          id: item.id,
          name: item.name,
          article: meta.articleCode || item.article,
          brand: item.brand,
          category: item.category,
          type: item.type,
          currentImageUrl: item.currentImageUrl,
          issueType: inspection.issueType,
          whatIsShown: inspection.whatIsShown || null,
          watermarkSource: inspection.source,
          watermarkReason: inspection.reason,
          watermarkDetectedText: inspection.detectedText || null,
          expectedArticle: meta.articleCode || null,
          expectedModels: meta.modelTokens,
          proposalType: bestVerified ? "replace_verified" : "placeholder_soon",
          proposedImageUrl: bestVerified ? bestVerified.url : "/images/photo-soon.svg",
          proposedDomain: bestVerified ? bestVerified.domain : "AutoPlumb (локальна заглушка)",
          proposedTitle: bestVerified ? bestVerified.title : "Фото скоро",
          proposedRelevance: bestVerified ? bestVerified.relevanceScore : 0,
          articleChecked: bestVerified ? bestVerified.articleChecked : meta.articleNorm.length >= 4,
          articleMatched: bestVerified ? bestVerified.articleMatched : false,
          modelChecked: bestVerified ? bestVerified.modelChecked : meta.modelAlts.length > 0,
          modelMatched: bestVerified ? bestVerified.modelMatched : false,
          matchedModels: bestVerified ? bestVerified.matchedModels : [],
          proposalNote: bestVerified
            ? bestVerified.articleMatched && bestVerified.modelMatched
              ? "AI Vision підтвердив: точний товар без водяного знаку (артикул і модель збіглись)"
              : bestVerified.articleMatched
              ? "AI Vision підтвердив: точний товар без водяного знаку (артикул збігся)"
              : "AI Vision підтвердив: фото відповідає деталі та без водяних знаків"
            : "Чистого точного фото без водяного знаку не знайдено — запропоновано нейтральну заглушку «Фото скоро»",
          alternatives: cleanAlternatives.slice(0, 5),
          queriesTried: searchResult.queriesTried,
        };
      });

      return res.json({
        drafts,
        skippedCleanIds,
        unverifiedIds,
        visionError: visionError || null,
        scannedCount: normalizedItems.length,
        visionEnabled: Boolean(useVisionCheck && process.env.GEMINI_API_KEY),
      });
    } catch (error: any) {
      console.error("Photo quality & watermark review batch failed:", error?.message || error);
      return res.status(502).json({ error: "Не вдалося виконати AI-перевірку фото." });
    }
  });

  // SSRF-safe server proxy to download a selected public web image (with fast 3.5s timeout + optional thumbUrl fallback)
  app.post("/api/ai/photos/import-web", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const rawUrl = String(req.body?.url || "").trim();
      const rawThumbUrl = String(req.body?.thumbUrl || "").trim();
      const sessionId = String(req.body?.sessionId || "").trim();
      const excludeHashes: string[] = Array.isArray(req.body?.excludeHashes) ? req.body.excludeHashes : [];
      const reserve = req.body?.reserve === true;

      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
        return res.status(400).json({ error: "Некоректне посилання на зображення." });
      }

      const normUrl = normalizeSourceKey(rawUrl);
      const session = getOrCreateAutopilotSession(sessionId);
      if (reserve && session && session.urls.has(normUrl)) {
        return res.status(409).json({
          error: "Це посилання вже використано для іншого товару.",
          duplicateUrl: normUrl,
        });
      }

      const downloadPublicImage = async (targetUrl: string): Promise<{ buf: Buffer; contentType: string } | null> => {
        const parsedSafe = await assertSafePublicHttpUrl(targetUrl);
        const host = parsedSafe.hostname.replace(/^www\./i, "");
        if (isHostTemporarilyBlocked(host)) return null;

        let currentUrl = parsedSafe.toString();
        let imgResp: any = null;

        try {
          for (let hop = 0; hop < 3; hop++) {
            const resp = await axios.get(currentUrl, {
              responseType: "arraybuffer",
              timeout: 3500,
              maxContentLength: 5 * 1024 * 1024,
              maxRedirects: 0,
              validateStatus: (status) => status >= 200 && status < 400,
              headers: {
                "User-Agent": SEARCH_BROWSER_HEADERS["User-Agent"],
                Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
              },
            });

            if (resp.status >= 300 && resp.status < 400 && resp.headers.location) {
              const nextResolved = new URL(String(resp.headers.location), currentUrl).toString();
              currentUrl = (await assertSafePublicHttpUrl(nextResolved)).toString();
              continue;
            }

            imgResp = resp;
            break;
          }
        } catch {
          recordHostFailure(host);
          return null;
        }

        if (!imgResp || !imgResp.data) {
          recordHostFailure(host);
          return null;
        }

        const contentType = String(imgResp.headers["content-type"] || "")
          .split(";")[0]
          .trim()
          .toLowerCase();

        if (!contentType.startsWith("image/") || contentType.includes("svg")) {
          return null;
        }

        const buf = Buffer.from(imgResp.data);
        if (buf.length < 2200) {
          return null;
        }

        recordHostSuccess(host);
        return { buf, contentType };
      };

      // Try full-resolution origin image first; if hotlink-blocked or slow, fall back immediately to CDN thumbnail
      let downloaded = await downloadPublicImage(rawUrl);
      if (!downloaded && rawThumbUrl && rawThumbUrl !== rawUrl && /^https?:\/\//i.test(rawThumbUrl)) {
        downloaded = await downloadPublicImage(rawThumbUrl);
      }

      if (!downloaded) {
        return res.status(502).json({ error: "Сервер зображення не відповів або заблокував завантаження." });
      }

      const { buf, contentType } = downloaded;
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      const shortSha = sha256.slice(0, 24);
      const excludeHashSet = new Set(excludeHashes.map((h) => String(h || "").trim().toLowerCase()));

      if (
        excludeHashSet.has(sha256) ||
        excludeHashSet.has(shortSha) ||
        (session && (session.hashes.has(sha256) || session.hashes.has(shortSha)))
      ) {
        return res.status(409).json({
          error: "Виявлено дублікат зображення (SHA-256 вже використовується іншим товаром).",
          duplicateHash: sha256,
        });
      }

      if (reserve && session) {
        session.urls.add(normUrl);
        session.hashes.add(sha256);
        session.hashes.add(shortSha);
      }

      const base64 = buf.toString("base64");
      res.json({
        dataUrl: `data:${contentType};base64,${base64}`,
        mimeType: contentType,
        bytes: buf.length,
        sha256,
      });
    } catch (error: any) {
      console.error("Web photo import failed:", error?.message || error);
      res.status(502).json({
        error: error?.message || "Не вдалося завантажити вибране фото з джерела.",
      });
    }
  });

  // Legacy server endpoints kept for compatibility — note: client writes directly via Firebase Auth Admin session
  app.post("/api/ai/photos/update-image", requireAdminAuth, aiLimiter, async (req, res) => {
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

  app.post("/api/ai/photos/batch-fix", requireAdminAuth, aiLimiter, async (req, res) => {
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

  app.post("/api/ai/photos/auto-fix-all", requireAdminAuth, aiLimiter, async (_req, res) => {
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

  // Rate-limited consultant chat endpoint
  app.post("/api/chat", chatLimiter, async (req, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 1000) {
      return res.status(400).json({ error: "Повідомлення має бути від 1 до 1000 символів." });
    }
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.json({
          response: "Дякуємо за звернення! Для швидкої консультації телефонуйте +380 68 918 0637 (Пн–Сб 08:30–19:00).",
        });
      }
      const { GoogleGenAI } = await import("@google/genai");
      const client = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const { response } = await generateContentWithFallback(client, {
        contents: `Ти ввічливий консультант інтернет-магазину автозапчастин (МТЗ, ЮМЗ, авто) та сантехніки Autoplamb (Україна). Відповідай коротко та по суті українською мовою. Контакт магазину: +380 68 918 0637, доставка Новою Поштою.\n\nПитання клієнта: ${message}`,
      });
      return res.json({ response: response.text?.trim() || null });
    } catch {
      return res.json({
        response: "Наші менеджери на зв'язку за телефоном +380 68 918 0637 або у чаті підтримки.",
      });
    }
  });

  // ==================== Delivery Helper API (Nova Poshta & Ukrposhta) ====================
  type DeliveryCityOption = {
    ref: string;
    deliveryCityRef: string;
    name: string;
    present: string;
    area: string;
    region: string;
    warehousesCount: number;
  };

  type DeliveryWarehouseOption = {
    id: string;
    title: string;
    shortAddress: string;
    number: string;
    kind: "branch" | "postomat" | "ukrposhta";
    maxWeight?: number;
    postcode?: string;
  };

  const POPULAR_UA_CITIES: DeliveryCityOption[] = [
    { ref: "e718a680-4b33-11e4-ab6d-005056801329", deliveryCityRef: "8d5a980d-391c-11dd-90d9-001a92567626", name: "Київ", present: "м. Київ, Київська обл.", area: "Київська", region: "", warehousesCount: 13085 },
    { ref: "e71abb60-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88f5-391c-11dd-90d9-001a92567626", name: "Львів", present: "м. Львів, Львівська обл.", area: "Львівська", region: "", warehousesCount: 3869 },
    { ref: "e71c2a15-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88d0-391c-11dd-90d9-001a92567626", name: "Одеса", present: "м. Одеса, Одеська обл.", area: "Одеська", region: "", warehousesCount: 2995 },
    { ref: "e717110a-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88f0-391c-11dd-90d9-001a92567626", name: "Дніпро", present: "м. Дніпро, Дніпропетровська обл.", area: "Дніпропетровська", region: "", warehousesCount: 4746 },
    { ref: "e71f8842-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88e0-391c-11dd-90d9-001a92567626", name: "Харків", present: "м. Харків, Харківська обл.", area: "Харківська", region: "", warehousesCount: 3305 },
    { ref: "e71629ab-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88de-391c-11dd-90d9-001a92567626", name: "Вінниця", present: "м. Вінниця, Вінницька обл.", area: "Вінницька", region: "", warehousesCount: 1662 },
    { ref: "e71d006d-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c8892-391c-11dd-90d9-001a92567626", name: "Полтава", present: "м. Полтава, Полтавська обл.", area: "Полтавська", region: "", warehousesCount: 1228 },
    { ref: "e717bce9-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c88c6-391c-11dd-90d9-001a92567626", name: "Запоріжжя", present: "м. Запоріжжя, Запорізька обл.", area: "Запорізька", region: "", warehousesCount: 2227 },
    { ref: "e7182b3c-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c8904-391c-11dd-90d9-001a92567626", name: "Івано-Франківськ", present: "м. Івано-Франківськ, Івано-Франківська обл.", area: "Івано-Франківська", region: "", warehousesCount: 727 },
    { ref: "e71fe3ca-4b33-11e4-ab6d-005056801329", deliveryCityRef: "db5c8902-391c-11dd-90d9-001a92567626", name: "Черкаси", present: "м. Черкаси, Черкаська обл.", area: "Черкаська", region: "", warehousesCount: 846 },
  ];

  const deliveryCache = new Map<string, { expiresAt: number; payload: unknown }>();
  const DELIVERY_CACHE_TTL_MS = 10 * 60 * 1000;

  const getCachedDelivery = <T,>(key: string): T | null => {
    const hit = deliveryCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      deliveryCache.delete(key);
      return null;
    }
    return hit.payload as T;
  };

  const setCachedDelivery = (key: string, payload: unknown) => {
    if (deliveryCache.size > 400) {
      const oldestKey = deliveryCache.keys().next().value;
      if (oldestKey) deliveryCache.delete(oldestKey);
    }
    deliveryCache.set(key, { expiresAt: Date.now() + DELIVERY_CACHE_TTL_MS, payload });
  };

  const callNovaPoshta = async (modelName: string, calledMethod: string, methodProperties: Record<string, string>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const resp = await fetch("https://api.novaposhta.ua/v2.0/json/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: process.env.NOVA_POSHTA_API_KEY || "",
          modelName,
          calledMethod,
          methodProperties,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error(`NP HTTP ${resp.status}`);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  };

  const searchUkrainianSettlements = async (query: string, limit = 15): Promise<DeliveryCityOption[]> => {
    const trimmed = query.trim();
    if (!trimmed) return POPULAR_UA_CITIES.slice(0, limit);

    const cacheKey = `cities:${trimmed.toLowerCase()}:${limit}`;
    const cached = getCachedDelivery<DeliveryCityOption[]>(cacheKey);
    if (cached) return cached;

    try {
      const data: any = await callNovaPoshta("Address", "searchSettlements", {
        CityName: trimmed,
        Limit: String(limit),
        Page: "1",
      });
      const addresses: any[] = data?.data?.[0]?.Addresses || [];
      const mapped: DeliveryCityOption[] = addresses
        .filter((a) => a && a.MainDescription)
        .map((a) => ({
          ref: String(a.Ref || ""),
          deliveryCityRef: String(a.DeliveryCity || ""),
          name: String(a.MainDescription || ""),
          present: String(a.Present || a.MainDescription || ""),
          area: String(a.Area || ""),
          region: String(a.Region || ""),
          warehousesCount: Number(a.Warehouses || 0),
        }));
      setCachedDelivery(cacheKey, mapped);
      return mapped;
    } catch {
      const qLower = trimmed.toLowerCase();
      return POPULAR_UA_CITIES.filter(
        (c) => c.name.toLowerCase().includes(qLower) || c.present.toLowerCase().includes(qLower)
      );
    }
  };

  app.get("/api/delivery/cities", async (req, res) => {
    const q = String(req.query.q || "").slice(0, 80).trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 25);
    try {
      const cities = await searchUkrainianSettlements(q, limit);
      return res.json({ cities });
    } catch {
      return res.json({ cities: POPULAR_UA_CITIES.slice(0, limit) });
    }
  });

  app.get("/api/delivery/warehouses", async (req, res) => {
    const provider = String(req.query.provider || "nova_poshta").trim();
    const rawCityRef = String(req.query.cityRef || "").slice(0, 80).trim();
    const rawCityName = String(req.query.cityName || "").slice(0, 100).trim();
    const q = String(req.query.q || "").slice(0, 80).trim();
    const kind = String(req.query.kind || "all").trim(); // all | branch | postomat
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 60);

    // Strip prefixes like "м. ", "с. ", "смт " and trailing region info for clean matching
    const cleanCityName = rawCityName
      .split(",")[0]
      .replace(/^(м\.|с\.|смт\.?|с-ще)\s*/i, "")
      .trim();

    if (!rawCityRef && !cleanCityName) {
      return res.json({ warehouses: [], resolvedCity: null });
    }

    const cacheKey = `wh:${provider}:${rawCityRef}:${cleanCityName.toLowerCase()}:${q.toLowerCase()}:${kind}:${limit}`;
    const cached = getCachedDelivery<{ warehouses: DeliveryWarehouseOption[]; resolvedCity: DeliveryCityOption | null }>(cacheKey);
    if (cached) return res.json(cached);

    try {
      if (provider === "ukrposhta") {
        const searchTerm = q
          ? `Укрпошта ${q} ${cleanCityName}`
          : `Укрпошта ${cleanCityName}`;
        const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=ua&accept-language=uk&limit=18&q=${encodeURIComponent(searchTerm)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          const resp = await fetch(url, {
            headers: {
              Accept: "application/json",
              "User-Agent": "AutoplambStore/1.0 (delivery-autocomplete)",
            },
            signal: controller.signal,
          });
          if (!resp.ok) throw new Error(`Nominatim HTTP ${resp.status}`);
          const rows: any[] = await resp.json();
          const seen = new Set<string>();
          const warehouses: DeliveryWarehouseOption[] = [];

          for (const row of rows) {
            if (!row) continue;
            const addr = row.address || {};
            const isPostOffice =
              row.type === "post_office" ||
              row.class === "amenity" ||
              /укрпошт|пошта|відділення/i.test(String(row.display_name || ""));
            if (!isPostOffice) continue;

            const postcode = String(addr.postcode || "").trim();
            const road = String(addr.road || addr.pedestrian || addr.square || "").trim();
            const house = String(addr.house_number || "").trim();
            const rawName = String(row.name || "").trim();
            const streetLine = [road, house].filter(Boolean).join(", ");

            const labelPrefix = postcode ? `Укрпошта ${postcode}` : "Укрпошта";
            const cleanBranchName =
              rawName && !/^укрпошта$/i.test(rawName) ? ` (${rawName})` : "";
            const title = `${labelPrefix}${cleanBranchName}${streetLine ? ` — ${streetLine}` : ""}`;
            const dedupeKey = `${postcode}|${streetLine.toLowerCase()}|${rawName.toLowerCase()}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);

            warehouses.push({
              id: String(row.place_id || dedupeKey),
              title,
              shortAddress: streetLine || String(row.display_name || "").split(",").slice(0, 3).join(", "),
              number: postcode,
              postcode,
              kind: "ukrposhta",
            });
            if (warehouses.length >= limit) break;
          }

          const payload = { warehouses, resolvedCity: null };
          setCachedDelivery(cacheKey, payload);
          return res.json(payload);
        } finally {
          clearTimeout(timer);
        }
      }

      // Default: Nova Poshta
      let resolvedCity: DeliveryCityOption | null = null;
      let targetCityRef = rawCityRef;

      if (!targetCityRef && cleanCityName) {
        const matches = await searchUkrainianSettlements(cleanCityName, 5);
        const exact =
          matches.find((c) => c.name.toLowerCase() === cleanCityName.toLowerCase() && c.deliveryCityRef) ||
          matches.find((c) => Boolean(c.deliveryCityRef));
        if (exact) {
          resolvedCity = exact;
          targetCityRef = exact.deliveryCityRef;
        }
      }

      if (!targetCityRef) {
        return res.json({ warehouses: [], resolvedCity: null });
      }

      const methodProps: Record<string, string> = {
        CityRef: targetCityRef,
        Limit: String(Math.max(limit * 2, 60)),
        Page: "1",
      };
      if (q) {
        methodProps.FindByString = q.replace(/^№\s*/, "");
      }
      // Official NP TypeOfWarehouseRef for Postomat vs Branch filtering when requested
      if (kind === "postomat") {
        methodProps.TypeOfWarehouseRef = "f9316480-5f2d-425d-bc2c-ac7cd29decf0";
      }

      const data: any = await callNovaPoshta("Address", "getWarehouses", methodProps);
      const rows: any[] = Array.isArray(data?.data) ? data.data : [];

      const warehouses: DeliveryWarehouseOption[] = [];
      for (const w of rows) {
        if (!w || !w.Description) continue;
        const isPostomat =
          String(w.CategoryOfWarehouse || "").toLowerCase() === "postomat" ||
          /поштомат/i.test(String(w.Description));
        if (kind === "branch" && isPostomat) continue;
        if (kind === "postomat" && !isPostomat) continue;

        const maxWeightNum = Number(w.TotalMaxWeightAllowed || w.PlaceMaxWeightAllowed || 0);
        warehouses.push({
          id: String(w.Ref || w.SiteKey || w.Number || w.Description),
          title: String(w.Description),
          shortAddress: String(w.ShortAddress || w.Description),
          number: String(w.Number || ""),
          kind: isPostomat ? "postomat" : "branch",
          maxWeight: maxWeightNum > 0 ? maxWeightNum : undefined,
        });
        if (warehouses.length >= limit) break;
      }

      const payload = { warehouses, resolvedCity };
      setCachedDelivery(cacheKey, payload);
      return res.json(payload);
    } catch {
      return res.json({ warehouses: [], resolvedCity: null });
    }
  });

  const resolvePublicBaseUrl = (req: express.Request): string => {
    const hostHeader = req.get("host");
    const proto = (req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim();
    if (hostHeader && !/^127\.0\.0\.1|^localhost/i.test(hostHeader)) {
      return `${proto}://${hostHeader}`;
    }
    const baseFromEnv = (process.env.APP_URL || "").replace(/\/+$/, "");
    if (baseFromEnv && !baseFromEnv.includes("MY_APP_URL")) {
      return baseFromEnv;
    }
    return "https://autoplamb.netlify.app";
  };

  // Dynamic robots.txt with absolute Sitemap URL
  app.get("/robots.txt", (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(
      `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /checkout\nDisallow: /profile\nDisallow: /auth\nDisallow: /wishlist\nDisallow: /compare\nDisallow: /api/\n\nSitemap: ${baseUrl}/sitemap.xml\n`
    );
  });

  // 6-hour in-memory cache for dynamic Firestore product & category sitemap entries (minimizes Firestore reads!)
  let cachedSitemapCatalog: {
    expiresAt: number;
    productEntries: Array<{ id: string; lastmod?: string }>;
    categoryEntries: Array<{ mode: "auto" | "plumbing"; category: string }>;
  } | null = null;

  const fetchLiveSitemapCatalog = async () => {
    if (cachedSitemapCatalog && Date.now() < cachedSitemapCatalog.expiresAt) {
      return cachedSitemapCatalog;
    }

    const projectId = process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || "autooo-26b7e";
    const dbId = process.env.FIREBASE_FIRESTORE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || "(default)";
    const productEntries: Array<{ id: string; lastmod?: string }> = [];
    const categoryKeySet = new Set<string>();
    const categoryEntries: Array<{ mode: "auto" | "plumbing"; category: string }> = [];

    try {
      let pageToken = "";
      // Fetch up to 2 lightweight pages (600 products max, masked to 3 tiny fields) within 2.5s budget
      for (let page = 0; page < 2; page++) {
        const qs = new URLSearchParams({
          pageSize: "300",
        });
        qs.append("mask.fieldPaths", "type");
        qs.append("mask.fieldPaths", "category");
        qs.append("mask.fieldPaths", "updated_at");
        if (pageToken) qs.set("pageToken", pageToken);

        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/products?${qs.toString()}`;
        const resp = await axios.get(url, { timeout: 2200, validateStatus: () => true });
        if (resp.status !== 200 || !Array.isArray(resp.data?.documents)) break;

        for (const d of resp.data.documents) {
          const fullName = String(d?.name || "");
          const docId = fullName.split("/").pop() || "";
          if (!docId) continue;

          const fields = d?.fields || {};
          const modeRaw = fields?.type?.stringValue === "plumbing" ? "plumbing" : "auto";
          const catRaw = String(fields?.category?.stringValue || "").trim();
          const updatedRaw =
            fields?.updated_at?.timestampValue ||
            d?.updateTime ||
            "";
          const lastmod = updatedRaw ? String(updatedRaw).slice(0, 10) : undefined;

          productEntries.push({ id: docId, lastmod });

          if (catRaw && catRaw.length >= 2 && catRaw.length <= 80) {
            const cKey = `${modeRaw}::${catRaw}`;
            if (!categoryKeySet.has(cKey)) {
              categoryKeySet.add(cKey);
              categoryEntries.push({ mode: modeRaw, category: catRaw });
            }
          }
        }

        pageToken = String(resp.data?.nextPageToken || "");
        if (!pageToken) break;
      }
    } catch {
      // Fall back gracefully to static routes + core categories
    }

    cachedSitemapCatalog = {
      expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      productEntries,
      categoryEntries,
    };
    return cachedSitemapCatalog;
  };

  // Dynamic XML Sitemap for Google Search Console & search engines
  app.get("/sitemap.xml", async (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
    const today = new Date().toISOString().split("T")[0];

    const staticRoutes = [
      { loc: "/", priority: "1.0", changefreq: "daily", lastmod: today },
      { loc: "/catalog/auto", priority: "0.9", changefreq: "daily", lastmod: today },
      { loc: "/catalog/plumbing", priority: "0.9", changefreq: "daily", lastmod: today },
      { loc: "/blog", priority: "0.8", changefreq: "weekly", lastmod: today },
      { loc: "/order-tracking/search", priority: "0.6", changefreq: "monthly", lastmod: today },
      { loc: "/legal/terms", priority: "0.4", changefreq: "yearly", lastmod: today },
      { loc: "/legal/privacy", priority: "0.4", changefreq: "yearly", lastmod: today },
      { loc: "/legal/cookies", priority: "0.3", changefreq: "yearly", lastmod: today },
    ];

    const coreCategories: Array<{ mode: "auto" | "plumbing"; category: string }> = [
      { mode: "auto", category: "Трактори МТЗ" },
      { mode: "auto", category: "Запчастини ЮМЗ" },
      { mode: "auto", category: "Акумулятори" },
      { mode: "auto", category: "Автохімія та оливи" },
      { mode: "auto", category: "Фільтри" },
      { mode: "auto", category: "Автоелектроніка" },
      { mode: "auto", category: "Автоінструменти" },
      { mode: "auto", category: "Автоаксесуари" },
      { mode: "plumbing", category: "Змішувачі" },
      { mode: "plumbing", category: "Опалення" },
      { mode: "plumbing", category: "Радіатори" },
      { mode: "plumbing", category: "Труби та фітинги" },
      { mode: "plumbing", category: "Водонагрівачі" },
      { mode: "plumbing", category: "Каналізація" },
      { mode: "plumbing", category: "Крани та арматура" },
    ];

    const liveCatalog = await fetchLiveSitemapCatalog();
    const seenLocs = new Set<string>(staticRoutes.map((r) => r.loc));

    const categoryRoutes: Array<{ loc: string; priority: string; changefreq: string; lastmod: string }> = [];
    for (const c of [...coreCategories, ...liveCatalog.categoryEntries]) {
      const loc = `/catalog/${c.mode}/${encodeURIComponent(c.category)}`;
      if (seenLocs.has(loc)) continue;
      seenLocs.add(loc);
      categoryRoutes.push({ loc, priority: "0.8", changefreq: "daily", lastmod: today });
    }

    const blogRoutes = fallbackBlogPosts.map((post) => ({
      loc: `/blog/${encodeURIComponent(post.id)}`,
      priority: "0.7",
      changefreq: "monthly",
      lastmod: today,
    }));

    const productRoutes = liveCatalog.productEntries.slice(0, 600).map((p) => ({
      loc: `/product/${encodeURIComponent(p.id)}`,
      priority: "0.7",
      changefreq: "weekly",
      lastmod: p.lastmod || today,
    }));

    const escapeXml = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const urls = [...staticRoutes, ...categoryRoutes, ...blogRoutes, ...productRoutes]
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeXml(baseUrl + u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=21600");
    res.send(xml);
  });

  return app;
}
