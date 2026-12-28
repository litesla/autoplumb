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
  app.use((_req, res, next) => {
    const isDev = process.env.NODE_ENV !== "production";

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");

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
    prefix: "auth",
    windowMs: 60 * 1000,
    max: 5,
    message: "Too many requests. Please try again after 60 seconds.",
  });

  const aiLimiter = createRateLimiter({
    prefix: "ai",
    windowMs: 60 * 1000,
    max: 30,
    message: "Забагато AI-запитів. Зачекайте хвилину та спробуйте ще раз.",
  });

  const chatLimiter = createRateLimiter({
    prefix: "chat",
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
    const apiKey = String(req.headers["x-api-key"] || "");
    const masterKey = process.env.EXTERNAL_API_KEY || "";

    const apiKeyBuf = Buffer.from(apiKey, "utf8");
    const masterKeyBuf = Buffer.from(masterKey, "utf8");
    const keysMatch =
      masterKeyBuf.length > 0 &&
      apiKeyBuf.length === masterKeyBuf.length &&
      crypto.timingSafeEqual(apiKeyBuf, masterKeyBuf);

    if (!keysMatch) {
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

  const GEMINI_MODEL_CHAIN = Array.from(
    new Set(
      [
        process.env.GEMINI_MODEL?.trim() || "",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-2.0-flash",
      ].filter(Boolean)
    )
  );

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
    prefix: "photo-search",
    windowMs: 60 * 1000,
    max: 480,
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
    "rozetka.com.ua",
    "epicentrk.ua",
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
    if (rawImageSearchCache.size > 500) {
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

  const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const enqueueDdgTask = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = ddgQueueChain.then(async () => {
      const now = Date.now();
      const waitUntil = Math.max(ddgLastRequestAt + ddgAdaptiveGapMs, ddgCooldownUntil);
      if (waitUntil > now) {
        await sleepMs(waitUntil - now);
      }
      ddgLastRequestAt = Date.now();
      return task();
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

  // Gemini query rewriter with strict 4.5s timeout so slow AI never stalls search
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
      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const domainLabel = params.type === "plumbing" ? "сантехніка / опалення" : "автозапчастини / автотовари";
      const prompt = `Дай 2 точні пошукові запити для пошуку чистого каталожного фото цього товару (білий фон, сама деталь, без цілого автомобіля):
Назва: "${params.name}"
Категорія: "${params.category || "—"}"
Бренд: "${params.brand || "—"}"
Артикул: "${params.article || "—"}"
Розділ: "${domainLabel}"

Поверни JSON із двома короткими запитами: 1) українською або російською для каталогів запчастин; 2) англійською для міжнародного пошуку OEM-деталі.`;

      const aiResult = await Promise.race([
        generateContentWithFallback(ai, {
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                queries: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ["queries"],
            },
          },
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
      ]);
      if (!aiResult?.response?.text) return [];

      const rawText = String(aiResult.response.text).replace(/```json/g, "").replace(/```/g, "").trim();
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
          timeout: 3600,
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

  // Shared fast multi-engine product photo search helper (Prom.ua parallel primary + paced DDG fallback)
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

    const runSearchPass = async (q: string, label: string, allowDdgFallback = true) => {
      const cleanQ = q.trim().slice(0, 140);
      if (!cleanQ || queriesTried.includes(cleanQ)) return;
      queriesTried.push(cleanQ);

      // Lane 1 (Primary): Prom.ua structured catalog — runs 100% in parallel with zero 403s!
      try {
        const foundProm = await queryPromCatalogImages(cleanQ, excludeSet, seenUrls, `${label}-prom`);
        addScoredCandidates(foundProm);
      } catch {
        // Silent fallback to Lane 2
      }

      // If Prom.ua already delivered strong matching catalog photos, skip DDG completely for maximum speed!
      if (strongCount() >= 2 || decentCount() >= 4) return;

      // Lane 2 (Fallback): Paced DuckDuckGo Images
      if (allowDdgFallback && !hitRateLimit) {
        let ddgCount = 0;
        try {
          const ddgResult = await queryDuckDuckGoImages(cleanQ, excludeSet, seenUrls, label);
          ddgCount = ddgResult.items.length;
          if (ddgResult.rateLimited) hitRateLimit = true;
          addScoredCandidates(ddgResult.items);
        } catch {
          // Silent fallback
        }

        // Lane 3 (Emergency fallback): Bing Images only when both Prom & DDG came up short
        if (ddgCount < 2 && strongCount() === 0) {
          try {
            const foundBing = await queryBingImages(cleanQ, excludeSet, seenUrls, `${label}-bing`);
            addScoredCandidates(foundBing);
          } catch {
            // Silent fallback
          }
        }
      }
    };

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

  // Turbo single-round-trip autopilot endpoint: searches, downloads, SHA-256 deduplicates, and reserves in 1 HTTP call
  app.post("/api/ai/photos/auto-pick", requireAdminAuth, photoSearchLimiter, async (req, res) => {
    try {
      const baseText = String(req.body?.query || req.body?.name || "").trim();
      const sessionId = String(req.body?.sessionId || "").trim();
      if (!baseText) {
        return res.status(400).json({ error: "Вкажіть назву товару." });
      }

      const searchResult = await searchProductWebCandidates({
        ...(req.body || {}),
        limit: 8,
      });

      if (searchResult.hitRateLimit && searchResult.candidates.length === 0) {
        return res.status(429).json({
          ok: false,
          rateLimited: true,
          reason: "Тимчасове обмеження частоти пошуку",
          triedQueries: searchResult.queriesTried,
          duplicatesHit: 0,
        });
      }

      if (searchResult.candidates.length === 0) {
        return res.json({
          ok: false,
          reason: "Не знайдено релевантного чистого фото за назвою",
          triedQueries: searchResult.queriesTried,
          duplicatesHit: 0,
        });
      }

      const session = getOrCreateAutopilotSession(sessionId);
      let duplicatesHit = 0;

      for (const cand of searchResult.candidates.slice(0, 4)) {
        const normUrl = normalizeSourceKey(cand.url);
        if (!normUrl || (session && session.urls.has(normUrl))) {
          duplicatesHit++;
          continue;
        }

        let downloaded = await downloadPublicImageFast(cand.url);
        if (!downloaded && cand.thumbUrl && cand.thumbUrl !== cand.url && /^https?:\/\//i.test(cand.thumbUrl)) {
          downloaded = await downloadPublicImageFast(cand.thumbUrl);
        }
        if (!downloaded) continue;

        const { buf, contentType } = downloaded;
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        const shortSha = sha256.slice(0, 24);

        if (session && (session.hashes.has(sha256) || session.hashes.has(shortSha))) {
          duplicatesHit++;
          continue;
        }

        if (session) {
          session.urls.add(normUrl);
          session.hashes.add(sha256);
          session.hashes.add(shortSha);
        }

        return res.json({
          ok: true,
          dataUrl: `data:${contentType};base64,${buf.toString("base64")}`,
          mimeType: contentType,
          bytes: buf.length,
          sha256,
          sourceUrl: cand.url,
          domain: cand.domain,
          relevanceScore: cand.relevanceScore,
          strategy: cand.strategy,
          usedAiQueryExpansion: searchResult.usedAiQueryExpansion,
          triedQueries: searchResult.queriesTried,
        });
      }

      return res.json({
        ok: false,
        reason:
          duplicatesHit > 0
            ? `Усі знайдені фото вже зайняті іншими товарами (${duplicatesHit} дублів)`
            : "Не вдалося завантажити знайдені фото з джерел",
        triedQueries: searchResult.queriesTried,
        duplicatesHit,
      });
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
      `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /checkout\nDisallow: /profile\nDisallow: /auth\nDisallow: /api/\n\nSitemap: ${baseUrl}/sitemap.xml\n`
    );
  });

  // Dynamic XML Sitemap for search engines
  app.get("/sitemap.xml", async (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);

    const today = new Date().toISOString().split("T")[0];
    const staticRoutes = [
      { loc: "/", priority: "1.0", changefreq: "daily" },
      { loc: "/blog", priority: "0.8", changefreq: "weekly" },
      { loc: "/order-tracking/search", priority: "0.6", changefreq: "monthly" },
      { loc: "/legal/terms", priority: "0.4", changefreq: "yearly" },
      { loc: "/legal/privacy", priority: "0.4", changefreq: "yearly" },
      { loc: "/legal/cookies", priority: "0.3", changefreq: "yearly" },
    ];

    const blogRoutes = fallbackBlogPosts.map((post) => ({
      loc: `/blog/${encodeURIComponent(post.id)}`,
      priority: "0.7",
      changefreq: "monthly",
    }));

    const escapeXml = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const urls = [...staticRoutes, ...blogRoutes]
      .map(
        (u) =>
          `  <url>\n    <loc>${escapeXml(baseUrl + u.loc)}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join("\n");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(xml);
  });

  return app;
}
