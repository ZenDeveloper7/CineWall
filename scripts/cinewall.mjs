#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const APP_ID = "zen.cinewall";
const API_BASE = "https://api.themoviedb.org/3";
const IMAGE_BASE = "https://image.tmdb.org/t/p/original";
const POSTER_BASE = "https://image.tmdb.org/t/p/w154";
const FRAMETHROWER_API_BASE = "https://framethrower.ai/api/v1";
const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const CUSTOM_STATE_DIR = process.env.CINEWALL_STATE_DIR || "";
const STATE_DIR = CUSTOM_STATE_DIR || path.join(STATE_HOME, "omarchy-cinewall");
const STATE_FILE = path.join(STATE_DIR, "state.json");
const PREVIEW_CACHE_DIR = path.join(STATE_DIR, "framethrower-previews");
const CURRENT_THEME_FILE = path.join(STATE_HOME, "omarchy", "current", "theme.name");
const TMDB_KEYRING_ATTRIBUTES = ["service", APP_ID, "credential", "tmdb-read-token"];
const FRAMETHROWER_KEYRING_ATTRIBUTES = ["service", APP_ID, "credential", "framethrower-api-token"];
const FOUR_K_WIDTH = 3840;
const MAX_ASPECT_DELTA = 0.10;
const MAX_IMAGE_BYTES = 80 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_STDIN_BYTES = 4 * 1024;
const MAX_STATE_BYTES = 2 * 1024 * 1024;
const MAX_BACKDROPS = 24;
const PREVIEW_CACHE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CACHE_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const SAFE_RASTER_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

function cleanText(value, limit) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
}

function normalizeTimestamp(value, fallback = "") {
  const text = cleanText(value, 64);
  const parsed = Date.parse(text);
  return text && Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function defaultState() {
  return {
    schemaVersion: 2,
    language: "en-US",
    wallpapers: [],
    lastMovie: null,
    lastDownloadedAt: ""
  };
}

function normalizeLanguage(value) {
  const language = String(value || "").trim();
  return /^[A-Za-z]{2}(?:-[A-Za-z]{2})?$/.test(language) ? language : "en-US";
}

function normalizeWallpaper(item) {
  if (!item || typeof item !== "object") return null;
  const fileName = String(item.fileName || "");
  const filePath = String(item.path || "");
  if (fileName.length > 255 || filePath.length > 4096 || !/^[A-Za-z0-9._-]+$/.test(fileName) || !path.isAbsolute(filePath)) return null;
  return {
    movieId: Math.floor(Number(item.movieId)) || 0,
    movieTitle: cleanText(item.movieTitle || "Movie", 200),
    fileName,
    path: filePath,
    width: Math.floor(Number(item.width)) || 0,
    height: Math.floor(Number(item.height)) || 0,
    voteAverage: Number(item.voteAverage) || 0,
    downloadedAt: normalizeTimestamp(item.downloadedAt)
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  return {
    schemaVersion: 2,
    language: normalizeLanguage(raw.language || raw.preferences?.language),
    wallpapers: (Array.isArray(raw.wallpapers) ? raw.wallpapers : []).map(normalizeWallpaper).filter(Boolean).slice(0, 500),
    lastMovie: raw.lastMovie && typeof raw.lastMovie === "object" ? {
      id: Math.floor(Number(raw.lastMovie.id)) || 0,
      title: cleanText(raw.lastMovie.title || "Movie", 200),
      downloaded: Math.max(0, Math.floor(Number(raw.lastMovie.downloaded)) || 0),
      available: Math.max(0, Math.floor(Number(raw.lastMovie.available)) || 0)
    } : null,
    lastDownloadedAt: normalizeTimestamp(raw.lastDownloadedAt)
  };
}

function loadState() {
  let state;
  try {
    if (fs.statSync(STATE_FILE).size > MAX_STATE_BYTES) return defaultState();
    state = normalizeState(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")));
  }
  catch (_) { return defaultState(); }
  const cleaned = purgeExpiredWallpapers(state);
  if (cleaned.removed > 0) saveState(cleaned.state);
  return cleaned.state;
}

function downloadIsExpired(item, now = Date.now()) {
  const downloadedAt = Date.parse(String(item?.downloadedAt || ""));
  return !Number.isFinite(downloadedAt) || now - downloadedAt >= MAX_CACHE_AGE_MS;
}

function isOwnedWallpaper(item, configHome = CONFIG_HOME) {
  const fileName = String(item?.fileName || "");
  const filePath = path.resolve(String(item?.path || ""));
  const backgroundRoot = path.resolve(configHome, "omarchy", "backgrounds") + path.sep;
  return filePath.startsWith(backgroundRoot)
    && path.basename(filePath) === fileName
    && /^tmdb-[0-9]+-[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(fileName);
}

function deleteOwnedWallpaper(item, configHome = CONFIG_HOME) {
  if (!isOwnedWallpaper(item, configHome)) throw new Error("CineWall will only delete wallpapers that it created");
  try {
    const details = fs.lstatSync(item.path);
    if (!details.isFile() || details.isSymbolicLink()) throw new Error("CineWall will not delete links or non-file paths");
    fs.unlinkSync(item.path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function isRegularOwnedWallpaper(item, configHome = CONFIG_HOME) {
  if (!isOwnedWallpaper(item, configHome)) return false;
  try {
    const details = fs.lstatSync(item.path);
    return details.isFile() && !details.isSymbolicLink();
  } catch (_) {
    return false;
  }
}

function purgeExpiredWallpapers(state, now = Date.now()) {
  const kept = [];
  let removed = 0;
  for (const item of state.wallpapers) {
    if (!downloadIsExpired(item, now)) {
      kept.push(item);
      continue;
    }
    if (isOwnedWallpaper(item)) {
      try {
        deleteOwnedWallpaper(item);
      } catch (error) {
        if (error?.code !== "ENOENT") {
          kept.push(item);
          continue;
        }
      }
    }
    removed++;
  }
  return { state: { ...state, wallpapers: kept }, removed };
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${STATE_FILE}.${process.pid}.${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(normalizeState(state), null, 2)}\n`, { mode: 0o600, flag: "wx" });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, STATE_FILE);
  } finally {
    try { fs.unlinkSync(temporary); } catch (_) {}
  }
}

function keyring(args, input = undefined) {
  return spawnSync("secret-tool", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 5000
  });
}

function requireKeyringSuccess(result, fallbackMessage) {
  if (result.error?.code === "ENOENT") throw new Error("secret-tool is required but is not installed");
  if (result.status !== 0) throw new Error(cleanText(result.stderr || fallbackMessage, 300));
}

function getKeyringSecret(attributes) {
  const result = keyring(["lookup", ...attributes]);
  if (result.error?.code === "ENOENT") throw new Error("secret-tool is required but is not installed");
  return result.status === 0 ? String(result.stdout || "").trim() : "";
}

function storeKeyringSecret(label, attributes, value) {
  const result = keyring(["store", `--label=${label}`, ...attributes], `${value}\n`);
  requireKeyringSuccess(result, "Could not save the API token");
}

function clearKeyringSecret(attributes) {
  const result = keyring(["clear", ...attributes]);
  requireKeyringSuccess(result, "Could not remove the API token from the keyring");
}

function fetchWithoutRedirects(url, options = {}) {
  return fetch(url, { ...options, redirect: "error" });
}

function isSafeRasterImageType(value) {
  return SAFE_RASTER_IMAGE_TYPES.has(String(value || "").split(";", 1)[0].trim().toLowerCase());
}

function rasterSignatureType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return "";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes.subarray(4, 8).toString("ascii") === "ftyp" && ["avif", "avis"].includes(bytes.subarray(8, 12).toString("ascii"))) return "image/avif";
  return "";
}

function responseRasterType(response, bytes) {
  const declared = String(response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  const detected = rasterSignatureType(bytes);
  return declared === detected && SAFE_RASTER_IMAGE_TYPES.has(detected) ? detected : "";
}

async function readResponseBytes(response, maximumBytes, sizeError, emptyError = "Image response did not contain a body") {
  if (!response.body) throw new Error(emptyError);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new Error(sizeError);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new Error(emptyError);
  return Buffer.concat(chunks, total);
}

async function readJsonResponse(response, provider) {
  const declaredHeader = response.headers.get("content-length");
  if (declaredHeader !== null) {
    const declaredSize = Number(declaredHeader);
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0 || declaredSize > MAX_JSON_RESPONSE_BYTES) {
      throw new Error(`${provider} response is too large (${response.status})`);
    }
  }
  const unreadable = `${provider} returned an unreadable response (${response.status})`;
  const bytes = await readResponseBytes(
    response,
    MAX_JSON_RESPONSE_BYTES,
    `${provider} response is too large (${response.status})`,
    unreadable
  );
  let payload;
  try { payload = JSON.parse(bytes.toString("utf8")); }
  catch (_) { throw new Error(unreadable); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error(unreadable);
  return payload;
}

const getTmdbToken = () => getKeyringSecret(TMDB_KEYRING_ATTRIBUTES);
const getFrameThrowerToken = () => getKeyringSecret(FRAMETHROWER_KEYRING_ATTRIBUTES);
const storeTmdbToken = token => storeKeyringSecret("CineWall TMDB token", TMDB_KEYRING_ATTRIBUTES, token);
const storeFrameThrowerToken = token => storeKeyringSecret("CineWall FrameThrower token", FRAMETHROWER_KEYRING_ATTRIBUTES, token);

async function readStdinLine(input = process.stdin) {
  const chunks = [];
  let total = 0;
  for await (const chunk of input) {
    const buffer = Buffer.from(chunk);
    const newline = buffer.indexOf(0x0a);
    const part = newline >= 0 ? buffer.subarray(0, newline) : buffer;
    total += part.length;
    if (total > MAX_STDIN_BYTES) throw new Error("Credential input is too large");
    chunks.push(part);
    if (newline >= 0) return Buffer.concat(chunks, total).toString("utf8").trim();
  }
  if (chunks.length) return Buffer.concat(chunks, total).toString("utf8").trim();
  return "";
}

async function apiRequest(endpoint, params = {}, suppliedToken = "") {
  const token = suppliedToken || getTmdbToken();
  if (!token) throw new Error("Add a TMDB API Read Access Token first");
  const url = new URL(`${API_BASE}${endpoint}`);
  const headers = { Accept: "application/json", "User-Agent": "cinewall/0.5.1" };
  if (token.startsWith("eyJ")) headers.Authorization = `Bearer ${token}`;
  else url.searchParams.set("api_key", token);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value) !== "") url.searchParams.set(key, String(value));
  }
  let response;
  try {
    response = await fetchWithoutRedirects(url, { headers, signal: AbortSignal.timeout(15000) });
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error("TMDB took too long to respond");
    throw new Error("Could not reach TMDB");
  }
  const payload = await readJsonResponse(response, "TMDB");
  if (!response.ok || payload?.success === false) {
    if (response.status === 401) throw new Error("TMDB rejected that token");
    if (response.status === 429) throw new Error("TMDB rate limit reached; try again shortly");
    throw new Error(cleanText(payload?.status_message || `TMDB request failed (${response.status})`, 300));
  }
  return payload;
}

async function frameThrowerRequest(endpoint, options = {}, suppliedToken = "") {
  const token = suppliedToken || getFrameThrowerToken();
  if (!token) throw new Error("Add a FrameThrower API token to use Mood / scene discovery");
  const url = new URL(`${FRAMETHROWER_API_BASE}${endpoint}`);
  for (const [key, value] of Object.entries(options.params || {})) {
    if (value !== undefined && value !== null && String(value) !== "") url.searchParams.set(key, String(value));
  }
  const method = options.method || "GET";
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "cinewall/0.5.1"
  };
  let body;
  if (options.body) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  let response;
  try {
    response = await fetchWithoutRedirects(url, { method, headers, body, signal: AbortSignal.timeout(20000) });
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error("FrameThrower took too long to respond");
    throw new Error("Could not reach FrameThrower");
  }
  const payload = await readJsonResponse(response, "FrameThrower");
  if (!response.ok) {
    if (response.status === 401) throw new Error("FrameThrower rejected that token");
    if (response.status === 402) throw new Error("FrameThrower credits are exhausted; top up in FrameThrower Settings → Billing");
    throw new Error(cleanText(payload?.error || `FrameThrower request failed (${response.status})`, 300));
  }
  return payload;
}

function normalizeFrameThrowerResults(payload) {
  const frames = (Array.isArray(payload?.data) ? payload.data : []).slice(0, 200);
  const byFilm = new Map();
  for (const frame of frames) {
    const film = frame?.film && typeof frame.film === "object" ? frame.film : {};
    const title = cleanText(film.title, 200);
    const slug = cleanText(film.slug, 200);
    if (!title || !slug) continue;
    const result = {
      provider: "framethrower",
      title,
      originalTitle: title,
      releaseDate: Number(film.year) > 0 ? `${Math.floor(Number(film.year))}` : "",
      year: Math.floor(Number(film.year)) || 0,
      slug,
      tmdbId: Math.floor(Number(film.tmdbId || film.tmdb_id)) || 0,
      previewUrl: cleanText(frame.thumbnail || frame.thumbUrl, 2048),
      deepLink: cleanText(frame.url || frame.deepLink, 2048),
      director: cleanText(film.director, 120),
      cinematographer: cleanText(film.cinematographer || film.dp, 120),
      sceneDescription: cleanText(frame.prompt || frame.metadata?.sceneDescription, 500),
      score: Number(frame.score) || 0
    };
    const previous = byFilm.get(slug);
    if (!previous || result.score > previous.score) byFilm.set(slug, result);
  }
  return [...byFilm.values()].slice(0, 8);
}

function safeFrameThrowerPreviewUrl(value) {
  let url;
  try { url = new URL(String(value || "")); }
  catch (_) { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port
    || (host !== "frames.shotspot.pro" && !host.endsWith(".framethrower.ai"))) return null;
  return url;
}

function safeTmdbPosterUrl(value) {
  if (!/^\/[A-Za-z0-9._-]+$/.test(String(value || ""))) return null;
  let url;
  try { url = new URL(`${POSTER_BASE}${value}`); }
  catch (_) { return null; }
  return url.protocol === "https:" && url.hostname === "image.tmdb.org" && !url.username && !url.password && !url.port
    ? url : null;
}

function publicFrameThrowerResult(result) {
  const { previewUrl: _previewUrl, deepLink: _deepLink, ...safeResult } = result;
  return safeResult;
}

function publicTmdbResult(result) {
  const { posterPath: _posterPath, ...safeResult } = result;
  return safeResult;
}

function purgePreviewCache(now = Date.now()) {
  let entries;
  try { entries = fs.readdirSync(PREVIEW_CACHE_DIR, { withFileTypes: true }); }
  catch (_) { return; }
  for (const entry of entries) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.jpg$/.test(entry.name)) continue;
    const filePath = path.join(PREVIEW_CACHE_DIR, entry.name);
    try {
      if (now - fs.statSync(filePath).mtimeMs >= PREVIEW_CACHE_AGE_MS) fs.unlinkSync(filePath);
    } catch (_) {}
  }
}

async function cacheApprovedPreview(url) {
  if (!url) return "";
  const fileName = `${createHash("sha256").update(url.href).digest("hex")}.jpg`;
  const destination = path.join(PREVIEW_CACHE_DIR, fileName);
  try {
    const details = fs.lstatSync(destination);
    if (details.isFile() && !details.isSymbolicLink() && details.size > 0) return destination;
  } catch (_) {}
  if (spawnSync("magick", ["-version"], { stdio: "ignore", timeout: 3000 }).status !== 0) return "";
  let response;
  try { response = await fetchWithoutRedirects(url, { signal: AbortSignal.timeout(15000) }); }
  catch (_) { return ""; }
  if (!response.ok || !isSafeRasterImageType(response.headers.get("content-type"))) return "";
  const declaredSize = Number(response.headers.get("content-length")) || 0;
  if (declaredSize > MAX_PREVIEW_BYTES) return "";
  let bytes;
  try { bytes = await readResponseBytes(response, MAX_PREVIEW_BYTES, "Preview is larger than the safe download limit"); }
  catch (_) { return ""; }
  if (!responseRasterType(response, bytes)) return "";
  fs.mkdirSync(PREVIEW_CACHE_DIR, { recursive: true, mode: 0o700 });
  const nonce = randomUUID();
  const input = path.join(PREVIEW_CACHE_DIR, `.${fileName}.${process.pid}.${nonce}.input`);
  const output = path.join(PREVIEW_CACHE_DIR, `.${fileName}.${process.pid}.${nonce}.jpg`);
  try {
    fs.writeFileSync(input, bytes, { mode: 0o600, flag: "wx" });
    const converted = spawnSync("magick", [
      "-limit", "memory", "128MiB",
      "-limit", "map", "256MiB",
      "-limit", "disk", "256MiB",
      "-limit", "width", "16384",
      "-limit", "height", "16384",
      input, "-auto-orient", "-thumbnail", "480x270>", "-strip", "-quality", "85", output
    ], {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 64 * 1024
    });
    if (converted.status !== 0 || !fs.existsSync(output)) return "";
    fs.chmodSync(output, 0o600);
    fs.renameSync(output, destination);
    return destination;
  } finally {
    try { fs.unlinkSync(input); } catch (_) {}
    try { fs.unlinkSync(output); } catch (_) {}
  }
}

async function cacheFrameThrowerPreview(value) {
  return cacheApprovedPreview(safeFrameThrowerPreviewUrl(value));
}

async function cacheTmdbPoster(value) {
  return cacheApprovedPreview(safeTmdbPosterUrl(value));
}

function chooseTmdbMovie(payload, title, year = 0) {
  const wantedTitle = cleanText(title, 200).toLocaleLowerCase();
  const wantedYear = Math.floor(Number(year)) || 0;
  const candidates = (Array.isArray(payload?.results) ? payload.results : [])
    .filter(movie => Math.floor(Number(movie?.id)) > 0)
    .map(movie => {
      const names = [movie.title, movie.original_title].map(value => cleanText(value, 200).toLocaleLowerCase());
      const releaseYear = Math.floor(Number(String(movie.release_date || "").slice(0, 4))) || 0;
      let score = names.includes(wantedTitle) ? 100 : 0;
      if (wantedYear && releaseYear === wantedYear) score += 50;
      else if (wantedYear && releaseYear && Math.abs(releaseYear - wantedYear) === 1) score += 10;
      score += Math.min(20, Math.max(0, Number(movie.popularity) || 0));
      return { movie, score };
    })
    .sort((a, b) => b.score - a.score);
  return candidates[0]?.movie || null;
}

function normalizeDisplays(monitors) {
  if (!Array.isArray(monitors)) return [];
  return monitors
    .filter(item => item && item.disabled !== true && item.dpmsStatus !== false)
    .map(item => {
      const transform = Math.floor(Number(item.transform)) || 0;
      let width = Math.floor(Number(item.width)) || 0;
      let height = Math.floor(Number(item.height)) || 0;
      if ([1, 3, 5, 7].includes(transform)) [width, height] = [height, width];
      return {
        name: cleanText(item.name || "Display", 200),
        description: cleanText(item.description || item.name || "Display", 300),
        width,
        height,
        scale: Number(item.scale) || 1,
        focused: item.focused === true
      };
    })
    .filter(item => item.width > 0 && item.height > 0);
}

function targetDisplay(displays) {
  if (!Array.isArray(displays) || displays.length === 0) return null;
  return displays.find(item => item.focused) || [...displays].sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function detectDisplays() {
  const result = spawnSync("hyprctl", ["-j", "monitors"], { encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024 });
  if (result.error?.code === "ENOENT") throw new Error("hyprctl is required to detect the desktop resolution");
  let monitors;
  try { monitors = JSON.parse(String(result.stdout || "")); }
  catch (_) { throw new Error("Could not read the active display resolution from Hyprland"); }
  const displays = normalizeDisplays(monitors);
  if (!displays.length) throw new Error("No active display was detected");
  return { displays, target: targetDisplay(displays) };
}

function selectBackdrops(payload, display) {
  if (!display || !display.width || !display.height) return [];
  const targetRatio = display.width / display.height;
  return (Array.isArray(payload?.backdrops) ? payload.backdrops : [])
    .map(item => ({
      filePath: String(item?.file_path || ""),
      width: Math.floor(Number(item?.width)) || 0,
      height: Math.floor(Number(item?.height)) || 0,
      aspectRatio: Number(item?.aspect_ratio) || 0,
      voteAverage: Number(item?.vote_average) || 0,
      voteCount: Math.floor(Number(item?.vote_count)) || 0
    }))
    .filter(item => /^\/[A-Za-z0-9._-]+$/.test(item.filePath))
    .filter(item => item.width >= Math.max(FOUR_K_WIDTH, display.width) && item.height >= display.height)
    .filter(item => item.width > item.height)
    .filter(item => Math.abs((item.width / item.height) / targetRatio - 1) <= MAX_ASPECT_DELTA)
    .sort((a, b) => b.voteAverage - a.voteAverage || b.voteCount - a.voteCount || b.width - a.width)
    .slice(0, MAX_BACKDROPS);
}

function currentThemeName() {
  let value = "";
  try { value = fs.readFileSync(CURRENT_THEME_FILE, "utf8").trim(); }
  catch (_) { throw new Error("Could not determine the current Omarchy theme"); }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) throw new Error("The current Omarchy theme name is unsafe");
  return value;
}

function wallpaperDirectory(themeName = currentThemeName()) {
  return path.join(CONFIG_HOME, "omarchy", "backgrounds", themeName);
}

function wallpaperFileName(movieId, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const safeExtension = [".jpg", ".jpeg", ".png", ".webp"].includes(extension) ? extension : ".jpg";
  const stem = path.basename(filePath, extension).replace(/[^A-Za-z0-9_-]/g, "");
  return `tmdb-${Math.floor(Number(movieId))}-${stem}${safeExtension}`;
}

function progressPayload(completed, total, movieTitle, fileName = "", status = "downloading") {
  const safeTotal = Math.max(0, Math.floor(Number(total)) || 0);
  const safeCompleted = Math.max(0, Math.min(safeTotal, Math.floor(Number(completed)) || 0));
  return {
    type: "progress",
    operation: "download",
    status: cleanText(status || "downloading", 40),
    completed: safeCompleted,
    total: safeTotal,
    movieTitle: cleanText(movieTitle || "Movie", 200),
    fileName: cleanText(fileName, 255)
  };
}

function emitProgress(completed, total, movieTitle, fileName = "", status = "downloading") {
  process.stdout.write(`${JSON.stringify(progressPayload(completed, total, movieTitle, fileName, status))}\n`);
}

async function downloadImage(url, destination) {
  let response;
  try { response = await fetchWithoutRedirects(url, { signal: AbortSignal.timeout(60000) }); }
  catch (error) {
    if (error?.name === "TimeoutError") throw new Error("Image download timed out");
    throw new Error("Could not download image");
  }
  if (!response.ok) throw new Error(`Image download failed (${response.status})`);
  if (!isSafeRasterImageType(response.headers.get("content-type"))) throw new Error("TMDB returned an unsupported image type");
  const declaredSize = Number(response.headers.get("content-length")) || 0;
  if (declaredSize > MAX_IMAGE_BYTES) throw new Error("Image is larger than the safe download limit");
  const bytes = await readResponseBytes(response, MAX_IMAGE_BYTES, "Image is larger than the safe download limit");
  const detectedType = responseRasterType(response, bytes);
  const extension = path.extname(destination).toLowerCase();
  const expectedTypes = extension === ".png" ? new Set(["image/png"])
    : extension === ".webp" ? new Set(["image/webp"])
      : new Set(["image/jpeg"]);
  if (!detectedType || !expectedTypes.has(detectedType)) throw new Error("TMDB image content does not match its declared format");
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { mode: 0o644, flag: "wx" });
    fs.renameSync(temporary, destination);
  } finally {
    try { fs.unlinkSync(temporary); } catch (_) {}
  }
}

function runOmarchy(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 15000, maxBuffer: 256 * 1024 });
  if (result.error?.code === "ENOENT") throw new Error(`${command} is required but is not installed`);
  if (result.status !== 0) throw new Error(cleanText(result.stderr || `Could not run ${command}`, 300));
}

function publicState(state, configured, displayInfo = null, frameThrowerConfigured = Boolean(getFrameThrowerToken())) {
  const normalized = normalizeState(state);
  return {
    configured,
    frameThrowerConfigured,
    language: normalized.language,
    wallpapers: normalized.wallpapers.filter(item => isRegularOwnedWallpaper(item)),
    lastMovie: normalized.lastMovie,
    lastDownloadedAt: normalized.lastDownloadedAt,
    display: displayInfo?.target || null,
    displays: displayInfo?.displays || []
  };
}

async function operationStatus() {
  return publicState(loadState(), Boolean(getTmdbToken()), detectDisplays());
}

async function operationSetToken() {
  const token = await readStdinLine();
  if (token.length < 20 || token.length > MAX_STDIN_BYTES || /\s/.test(token)) throw new Error("That does not look like a TMDB token");
  await apiRequest("/configuration", {}, token);
  storeTmdbToken(token);
  return publicState(loadState(), true, detectDisplays());
}

async function operationSetFrameThrowerToken() {
  const token = await readStdinLine();
  if (!/^ft_[A-Za-z0-9_-]{12,512}$/.test(token)) throw new Error("That does not look like a FrameThrower token");
  await frameThrowerRequest("/suggest", { params: { q: "kub" } }, token);
  storeFrameThrowerToken(token);
  return publicState(loadState(), Boolean(getTmdbToken()), detectDisplays(), true);
}

async function operationSearch(query) {
  const state = loadState();
  const text = cleanText(query, 200);
  const displayInfo = detectDisplays();
  if (text.length < 2) return { ...publicState(state, Boolean(getTmdbToken()), displayInfo), results: [] };
  const payload = await apiRequest("/search/movie", {
    query: text,
    include_adult: "false",
    language: state.language,
    page: 1
  });
  const internalResults = (Array.isArray(payload.results) ? payload.results : []).slice(0, 10).map(movie => ({
    id: Math.floor(Number(movie.id)) || 0,
    title: cleanText(movie.title || movie.original_title || "Untitled movie", 200),
    originalTitle: cleanText(movie.original_title, 200),
    posterPath: cleanText(movie.poster_path, 256),
    releaseDate: cleanText(movie.release_date, 32)
  })).filter(movie => movie.id > 0);
  for (const result of internalResults) result.previewPath = await cacheTmdbPoster(result.posterPath);
  const results = internalResults.map(publicTmdbResult);
  return { ...publicState(state, true, displayInfo), results };
}

async function operationDiscover(query) {
  const state = loadState();
  const text = cleanText(query, 200);
  const displayInfo = detectDisplays();
  if (text.length < 2) return { ...publicState(state, Boolean(getTmdbToken()), displayInfo), results: [] };
  const payload = await frameThrowerRequest("/search", {
    method: "POST",
    body: { query: text, limit: 20, mode: "hybrid" }
  });
  purgePreviewCache();
  const internalResults = normalizeFrameThrowerResults(payload);
  for (const result of internalResults) result.previewPath = await cacheFrameThrowerPreview(result.previewUrl);
  const results = internalResults.map(publicFrameThrowerResult);
  return { ...publicState(state, Boolean(getTmdbToken()), displayInfo, true), results };
}

async function operationLanguage(language) {
  const state = loadState();
  state.language = normalizeLanguage(language);
  saveState(state);
  return publicState(state, Boolean(getTmdbToken()), detectDisplays());
}

async function operationDownloadDiscovery(title, year, suppliedTmdbId) {
  let id = Math.floor(Number(suppliedTmdbId)) || 0;
  if (!id) {
    const state = loadState();
    const payload = await apiRequest("/search/movie", {
      query: cleanText(title, 200),
      include_adult: "false",
      language: state.language,
      page: 1,
      year: Math.floor(Number(year)) || undefined
    });
    const match = chooseTmdbMovie(payload, title, year);
    id = Math.floor(Number(match?.id)) || 0;
  }
  if (!id) throw new Error(`TMDB could not match the FrameThrower film “${cleanText(title || "Movie", 200)}”`);
  return operationDownload(id);
}

async function operationDownload(movieId) {
  const id = Math.floor(Number(movieId));
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid TMDB movie id");
  const state = loadState();
  const displayInfo = detectDisplays();
  const [detail, images] = await Promise.all([
    apiRequest(`/movie/${id}`, { language: state.language }),
    apiRequest(`/movie/${id}/images`)
  ]);
  const title = cleanText(detail.title || detail.original_title || "Movie", 200);
  const selected = selectBackdrops(images, displayInfo.target);
  if (!selected.length) {
    throw new Error(`No 4K backdrops fit ${displayInfo.target.width}×${displayInfo.target.height} for ${title}`);
  }
  const outputDir = wallpaperDirectory();
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o755 });
  const downloaded = [];
  const failures = [];
  emitProgress(0, selected.length, title, "", "starting");
  for (let index = 0; index < selected.length; index++) {
    const backdrop = selected[index];
    const fileName = wallpaperFileName(id, backdrop.filePath);
    const destination = path.join(outputDir, fileName);
    emitProgress(index, selected.length, title, fileName);
    try {
      let destinationReady = false;
      try {
        const details = fs.lstatSync(destination);
        if (!details.isFile() || details.isSymbolicLink()) throw new Error("Wallpaper destination is not a regular file");
        destinationReady = details.size > 0;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      if (!destinationReady) {
        await downloadImage(`${IMAGE_BASE}${backdrop.filePath}`, destination);
      }
      downloaded.push({
        movieId: id,
        movieTitle: title,
        fileName,
        path: destination,
        width: backdrop.width,
        height: backdrop.height,
        voteAverage: backdrop.voteAverage,
        downloadedAt: new Date().toISOString()
      });
    } catch (error) {
      failures.push({ fileName, error: cleanText(error.message || error, 300) });
    }
    emitProgress(index + 1, selected.length, title, fileName);
  }
  if (!downloaded.length) throw new Error(`None of ${selected.length} matching 4K backdrops could be downloaded`);
  const byPath = new Map(state.wallpapers.map(item => [item.path, item]));
  for (const item of downloaded) byPath.set(item.path, item);
  state.wallpapers = [...byPath.values()];
  state.lastMovie = { id, title, downloaded: downloaded.length, available: selected.length };
  state.lastDownloadedAt = new Date().toISOString();
  saveState(state);
  runOmarchy("omarchy-theme-bg-set", [downloaded[0].path]);
  return { ...publicState(state, true, displayInfo), downloaded: downloaded.length, available: selected.length, failures };
}

async function operationSet(fileName) {
  const state = loadState();
  const name = String(fileName || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid wallpaper name");
  const wallpaper = state.wallpapers.find(item => item.fileName === name);
  if (!wallpaper || !isRegularOwnedWallpaper(wallpaper)) throw new Error("That wallpaper is no longer available");
  runOmarchy("omarchy-theme-bg-set", [wallpaper.path]);
  return publicState(state, true, detectDisplays());
}

async function operationDelete(fileName) {
  const state = loadState();
  const name = String(fileName || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid wallpaper name");
  const wallpaper = state.wallpapers.find(item => item.fileName === name);
  if (!wallpaper) throw new Error("That wallpaper is no longer available");
  const deleted = deleteOwnedWallpaper(wallpaper);
  state.wallpapers = state.wallpapers.filter(item => item.fileName !== name);
  if (state.wallpapers.length === 0) {
    state.lastMovie = null;
    state.lastDownloadedAt = "";
  }
  saveState(state);
  return { ...publicState(state, Boolean(getTmdbToken()), detectDisplays()), deleted: deleted ? 1 : 0 };
}

async function operationDeleteAll() {
  const state = loadState();
  const kept = [];
  const failures = [];
  let deleted = 0;
  for (const wallpaper of state.wallpapers) {
    try {
      if (!isOwnedWallpaper(wallpaper)) {
        kept.push(wallpaper);
        continue;
      }
      deleteOwnedWallpaper(wallpaper);
      deleted++;
    } catch (error) {
      kept.push(wallpaper);
      failures.push({ fileName: wallpaper.fileName, error: cleanText(error.message || error, 300) });
    }
  }
  state.wallpapers = kept;
  if (state.wallpapers.length === 0) {
    state.lastMovie = null;
    state.lastDownloadedAt = "";
  }
  saveState(state);
  return { ...publicState(state, Boolean(getTmdbToken()), detectDisplays()), deleted, failures };
}

async function operationNext() {
  runOmarchy("omarchy-theme-bg-next", []);
  return publicState(loadState(), Boolean(getTmdbToken()), detectDisplays());
}

async function run(operation, args) {
  switch (operation) {
    case "status": return operationStatus();
    case "token-set": return operationSetToken();
    case "token-clear": clearKeyringSecret(TMDB_KEYRING_ATTRIBUTES); return publicState(loadState(), false, detectDisplays());
    case "framethrower-token-set": return operationSetFrameThrowerToken();
    case "framethrower-token-clear": clearKeyringSecret(FRAMETHROWER_KEYRING_ATTRIBUTES); return publicState(loadState(), Boolean(getTmdbToken()), detectDisplays(), false);
    case "search": return operationSearch(args.join(" "));
    case "discover": return operationDiscover(args.join(" "));
    case "language": return operationLanguage(args[0]);
    case "download": return operationDownload(args[0]);
    case "download-discovery": return operationDownloadDiscovery(args[0], args[1], args[2]);
    case "set": return operationSet(args[0]);
    case "delete": return operationDelete(args[0]);
    case "delete-all": return operationDeleteAll();
    case "next": return operationNext();
    default: throw new Error(`Unknown operation: ${operation || "(blank)"}`);
  }
}

async function main() {
  const [operation = "status", ...args] = process.argv.slice(2);
  try {
    const payload = await run(operation, args);
    process.stdout.write(`${JSON.stringify({ ok: true, operation, ...payload })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, operation, error: cleanText(error.message || error, 500) })}\n`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) await main();

export {
  FOUR_K_WIDTH,
  MAX_BACKDROPS,
  MAX_CACHE_AGE_MS,
  MAX_JSON_RESPONSE_BYTES,
  MAX_STDIN_BYTES,
  MAX_ASPECT_DELTA,
  apiRequest,
  cleanText,
  deleteOwnedWallpaper,
  downloadIsExpired,
  isOwnedWallpaper,
  isRegularOwnedWallpaper,
  chooseTmdbMovie,
  normalizeFrameThrowerResults,
  publicFrameThrowerResult,
  publicTmdbResult,
  safeFrameThrowerPreviewUrl,
  safeTmdbPosterUrl,
  fetchWithoutRedirects,
  frameThrowerRequest,
  isSafeRasterImageType,
  rasterSignatureType,
  readResponseBytes,
  readJsonResponse,
  requireKeyringSuccess,
  normalizeDisplays,
  normalizeState,
  progressPayload,
  readStdinLine,
  selectBackdrops,
  targetDisplay,
  wallpaperFileName
};
