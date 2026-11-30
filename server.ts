import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ALL_UNIQUE_ROOM_NAMES,
  CENTER_CODE,
  CENTER_NAME,
  DEFAULT_FORMAT_ID,
  DEPARTMENT_ID,
  ROOM_GROUPS,
  TIME_SLOTS,
} from './src/data/roomGroups.ts';
import type {
  DayTimetableResponse,
  GridDaySchedule,
  PeriodDetail,
  RoomDaySchedule,
  SlotState,
  TeacherDaySession,
  TeacherInfo,
  TeacherScheduleResponse,
  WeekDaySummary,
} from './src/data/roomGroups.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Hardcoded institutional WebUntis origin (UPV/EHU) — never derived from user input
const WEBUNTIS_ORIGIN = 'https://ehu.webuntis.com';
const WEBUNTIS_BASE = `${WEBUNTIS_ORIGIN}/WebUntis`;
const WEBUNTIS_PUBLIC_URL = `${WEBUNTIS_BASE}/?school=ehu`;
const DEFAULT_SCHOOL_COOKIE = 'schoolname="_ZWh1"';
const USER_AGENT =
  'Mozilla/5.0 (compatible; EIB-306-Horarios/2.0; +https://ehu.webuntis.com)';

// Tuned TTLs and resilience thresholds to prevent stale/poisoned state
const SESSION_TTL_MS = 12 * 60 * 1000;
const DIRECTORY_TTL_MS = 30 * 60 * 1000;
const WEEK_CACHE_TTL_MS = 5 * 60 * 1000;
const PARTIAL_WEEK_CACHE_TTL_MS = 45 * 1000;
const TEACHER_CACHE_TTL_MS = 5 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 2 * 1000;
const MAX_CACHED_WEEKS = 16;
const MAX_CACHED_TEACHERS = 120;
const FETCH_CONCURRENCY = 6;
const MAX_REQUEST_ATTEMPTS = 3;

interface SessionState {
  cookieHeader: string;
  fetchedAt: number;
}

interface RoomDirectoryEntry {
  id: number;
  name: string;
  longName: string;
  capacity: number;
}

interface DirectoryState {
  roomsByName: Map<string, RoomDirectoryEntry>;
  missingRooms: string[];
  teachersById: Map<number, TeacherInfo>;
  teachersByCode: Map<string, TeacherInfo>;
  departmentId: number;
  formatId: number;
  lastImportTimestamp: number | null;
  fetchedAt: number;
}

interface RawWebUntisDepartment {
  id: number;
  name?: string;
  longName?: string;
}

interface RawWebUntisFormat {
  id: number;
  name?: string;
  longName?: string;
}

interface RawWebUntisElement {
  type: number;
  id: number;
  name?: string;
  forename?: string;
  longName?: string;
  displayname?: string;
  alternatename?: string;
  dids?: number[];
  capacity?: number;
}

interface RawWebUntisPeriodElement {
  type: number;
  id: number;
  state?: string;
}

interface RawWebUntisPeriod {
  id: number;
  date: number; // YYYYMMDD
  startTime: number; // HHMM
  endTime: number; // HHMM
  cellState?: string;
  lessonText?: string;
  periodText?: string;
  substText?: string;
  is?: {
    cancelled?: boolean;
    exam?: boolean;
    event?: boolean;
    confirmed?: boolean;
  };
  elements?: RawWebUntisPeriodElement[];
}

interface WeekCacheEntry {
  weekKey: string;
  fetchedAt: number;
  syncedRooms: number;
  failedRooms: string[];
  // dateYYYYMMDD -> roomName -> PeriodDetail[]
  byDateAndRoom: Map<string, Map<string, PeriodDetail[]>>;
}

interface TeacherWeekCacheEntry {
  fetchedAt: number;
  byDate: Map<string, TeacherDaySession[]>;
}

let sessionCache: SessionState | null = null;
let sessionPromise: Promise<SessionState> | null = null;
let directoryCache: DirectoryState | null = null;
let directoryPromise: Promise<DirectoryState> | null = null;
let lastSyncError: { message: string; at: string } | null = null;
const weekCache = new Map<string, WeekCacheEntry>();
const weekInFlight = new Map<string, Promise<WeekCacheEntry>>();
const teacherWeekCache = new Map<string, TeacherWeekCacheEntry>();
const teacherWeekInFlight = new Map<string, Promise<TeacherWeekCacheEntry>>();
const lastManualRefresh = new Map<string, number>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMatchKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._\-\s]+/g, '')
    .trim();
}

function isValidISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2020 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function getMondayKey(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dow = dt.getUTCDay();
  const offset = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + offset);
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

function addDaysISO(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + delta);
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

function formatUntisTime(hhmm: number): string {
  const h = Math.floor(hhmm / 100);
  const m = hhmm % 100;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function toTitleCaseName(raw: string): string {
  const minor = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'i']);
  return raw
    .trim()
    .split(/\s+/)
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (idx > 0 && minor.has(lower)) return lower;
      return lower
        .split('-')
        .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
        .join('-');
    })
    .join(' ');
}

function formatTeacherFullName(el: RawWebUntisElement): string {
  const forename = (el.forename || '').trim();
  const surname = (el.longName || '').trim();
  const code = (el.name || '').trim();
  if (forename && surname && surname !== code) {
    return toTitleCaseName(`${forename} ${surname}`);
  }
  if (surname && surname !== code) {
    return toTitleCaseName(surname);
  }
  if (el.displayname && el.displayname !== code) {
    return toTitleCaseName(el.displayname);
  }
  return code || String(el.id);
}

function extractSetCookiePairs(response: Response): Array<[string, string]> {
  const headersObj = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const list =
    typeof headersObj.getSetCookie === 'function'
      ? headersObj.getSetCookie()
      : [response.headers.get('set-cookie') ?? ''];

  const pairs: Array<[string, string]> = [];
  for (const rawCookie of list) {
    if (!rawCookie) continue;
    const firstPart = rawCookie.split(';')[0].trim();
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const key = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (key && val) {
        pairs.push([key, val]);
      }
    }
  }
  return pairs;
}

function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Acquires a fresh WebUntis public session cookie jar.
 * Follows redirects manually so Set-Cookie headers emitted on 302 hops are never lost,
 * and always keeps schoolname="_ZWh1" as a safeguard so public endpoints remain reachable.
 */
async function getSession(forceRefresh = false): Promise<SessionState> {
  if (
    !forceRefresh &&
    sessionCache &&
    Date.now() - sessionCache.fetchedAt < SESSION_TTL_MS
  ) {
    return sessionCache;
  }
  if (!forceRefresh && sessionPromise) {
    return sessionPromise;
  }

  const promise = (async (): Promise<SessionState> => {
    const jar = new Map<string, string>();
    let currentUrl = WEBUNTIS_PUBLIC_URL;

    for (let hop = 0; hop < 5; hop += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'text/html,application/xhtml+xml',
            ...(jar.size > 0 ? { Cookie: serializeCookieJar(jar) } : {}),
          },
          signal: controller.signal,
        });

        for (const [k, v] of extractSetCookiePairs(res)) {
          jar.set(k, v);
        }

        const location = res.headers.get('location');
        if (
          res.status >= 300 &&
          res.status < 400 &&
          location
        ) {
          const resolved = new URL(location, currentUrl);
          // Only follow redirects within the institutional WebUntis origin
          if (resolved.origin !== WEBUNTIS_ORIGIN) {
            break;
          }
          currentUrl = resolved.toString();
          continue;
        }
        break;
      } finally {
        clearTimeout(timeout);
      }
    }

    if (!jar.has('schoolname')) {
      jar.set('schoolname', '"_ZWh1"');
    }

    const cookieHeader =
      serializeCookieJar(jar) || DEFAULT_SCHOOL_COOKIE;

    const state: SessionState = {
      cookieHeader,
      fetchedAt: Date.now(),
    };
    sessionCache = state;
    return state;
  })();

  sessionPromise = promise;
  try {
    return await promise;
  } finally {
    if (sessionPromise === promise) {
      sessionPromise = null;
    }
  }
}

interface WebUntisEnvelope {
  error?: { code?: number; message?: string } | string;
  data?: {
    error?: { code?: number; message?: string } | string;
    result?: unknown;
    elements?: unknown;
  };
}

/**
 * Fetches JSON from WebUntis with automatic session renewal, non-JSON HTML detection,
 * WebUntis HTTP-200 error payload detection, and exponential backoff retries.
 */
async function fetchWebUntisJson<T>(pathAndQuery: string): Promise<T> {
  let lastErr: Error | null = null;

  for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt += 1) {
    const forceNewSession = attempt > 1;
    const session = await getSession(forceNewSession);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const res = await fetch(`${WEBUNTIS_BASE}${pathAndQuery}`, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Cookie: session.cookieHeader,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: controller.signal,
      });

      // Capture rotated cookies if WebUntis issues them on API responses
      const rotated = extractSetCookiePairs(res);
      if (rotated.length > 0 && sessionCache) {
        const jar = new Map<string, string>();
        for (const segment of sessionCache.cookieHeader.split(';')) {
          const idx = segment.indexOf('=');
          if (idx > 0) {
            jar.set(segment.slice(0, idx).trim(), segment.slice(idx + 1).trim());
          }
        }
        for (const [k, v] of rotated) {
          jar.set(k, v);
        }
        sessionCache = {
          cookieHeader: serializeCookieJar(jar),
          fetchedAt: Date.now(),
        };
      }

      if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        sessionCache = null;
        throw new Error(`Sesión WebUntis expirada o redirigida (HTTP ${res.status})`);
      }

      if (res.status === 429 || res.status >= 500) {
        throw new Error(`WebUntis temporalmente no disponible (HTTP ${res.status})`);
      }

      if (!res.ok) {
        throw new Error(`WebUntis respondió con estado HTTP ${res.status}`);
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const rawText = await res.text();
      const trimmed = rawText.trim();

      if (
        !trimmed ||
        trimmed.startsWith('<') ||
        (contentType.includes('text/html') && !trimmed.startsWith('{'))
      ) {
        sessionCache = null;
        throw new Error(
          'WebUntis devolvió HTML en lugar de JSON (posible sesión caducada).'
        );
      }

      let parsed: T & WebUntisEnvelope;
      try {
        parsed = JSON.parse(trimmed) as T & WebUntisEnvelope;
      } catch {
        sessionCache = null;
        throw new Error('Respuesta JSON incompleta o inválida desde WebUntis.');
      }

      const envelopeError = parsed?.error ?? parsed?.data?.error;
      if (envelopeError) {
        sessionCache = null;
        const errDetail =
          typeof envelopeError === 'string'
            ? envelopeError
            : envelopeError.message || `código ${envelopeError.code ?? 'desconocido'}`;
        throw new Error(`Error lógico de WebUntis: ${errDetail}`);
      }

      return parsed as T;
    } catch (err) {
      lastErr =
        err instanceof Error
          ? err
          : new Error('Error de red al consultar WebUntis.');
      if (attempt < MAX_REQUEST_ATTEMPTS) {
        await sleep(300 * attempt * attempt);
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  throw lastErr ?? new Error('No se pudo obtener respuesta válida de WebUntis.');
}

function resolveDepartmentId(
  departments: RawWebUntisDepartment[]
): number {
  const exact = departments.find((d) => d.id === DEPARTMENT_ID);
  if (exact) return exact.id;

  const byCodeOrName = departments.find((d) => {
    const text = normalizeMatchKey(`${d.name ?? ''} ${d.longName ?? ''}`);
    return (
      text.includes(CENTER_CODE) ||
      (text.includes('bilbao') && text.includes('ingenier')) ||
      (text.includes('bilbo') && text.includes('ingeniaritza'))
    );
  });
  return byCodeOrName?.id ?? DEPARTMENT_ID;
}

function resolveFormatId(
  formats: RawWebUntisFormat[],
  selectedFormatId?: number
): number {
  if (formats.length === 0) {
    return typeof selectedFormatId === 'number' && selectedFormatId > 0
      ? selectedFormatId
      : DEFAULT_FORMAT_ID;
  }

  const exactDefault = formats.find((f) => f.id === DEFAULT_FORMAT_ID);
  if (exactDefault) return exactDefault.id;

  const centerFormats = formats.filter((f) =>
    `${f.name ?? ''} ${f.longName ?? ''}`.includes(CENTER_CODE)
  );
  if (centerFormats.length > 0) {
    const preferredRoomFormat = centerFormats.find((f) => {
      const key = normalizeMatchKey(`${f.name ?? ''} ${f.longName ?? ''}`);
      return (
        key.includes('euiti') ||
        key.includes('aulas') ||
        key.includes('ikasgelak') ||
        key.includes('total')
      );
    });
    return (preferredRoomFormat ?? centerFormats[0]).id;
  }

  if (
    typeof selectedFormatId === 'number' &&
    formats.some((f) => f.id === selectedFormatId)
  ) {
    return selectedFormatId;
  }

  return formats[0].id;
}

/**
 * Resilient 4-tier room matching so minor WebUntis spacing/casing/punctuation
 * tweaks never silently drop a room from the grid.
 */
function findMatchingRoomElement(
  roomName: string,
  elements: RawWebUntisElement[],
  departmentId: number
): RawWebUntisElement | undefined {
  const inDept = (el: RawWebUntisElement) =>
    Array.isArray(el.dids) && el.dids.includes(departmentId);

  // Tier 1: Exact name inside Center 306 department
  const exactInDept = elements.find(
    (el) => el.name === roomName && inDept(el)
  );
  if (exactInDept) return exactInDept;

  // Tier 2: Exact name globally
  const exactGlobal = elements.find((el) => el.name === roomName);
  if (exactGlobal) return exactGlobal;

  // Tier 3: Normalized name (case/space/dot/accent insensitive) in dept, then global
  const targetKey = normalizeMatchKey(roomName);
  const normInDept = elements.find(
    (el) => el.name && normalizeMatchKey(el.name) === targetKey && inDept(el)
  );
  if (normInDept) return normInDept;

  const normGlobal = elements.find(
    (el) => el.name && normalizeMatchKey(el.name) === targetKey
  );
  if (normGlobal) return normGlobal;

  // Tier 4: Normalized longName or displayname inside Center 306 department
  return elements.find((el) => {
    if (!inDept(el)) return false;
    const longKey = el.longName ? normalizeMatchKey(el.longName) : '';
    const displayKey = el.displayname ? normalizeMatchKey(el.displayname) : '';
    return longKey === targetKey || displayKey === targetKey;
  });
}

async function getRoomDirectory(forceRefresh = false): Promise<DirectoryState> {
  if (
    !forceRefresh &&
    directoryCache &&
    directoryCache.roomsByName.size > 0 &&
    Date.now() - directoryCache.fetchedAt < DIRECTORY_TTL_MS
  ) {
    return directoryCache;
  }
  if (!forceRefresh && directoryPromise) {
    return directoryPromise;
  }

  const promise = (async (): Promise<DirectoryState> => {
    const [roomsPayload, teachersPayload] = await Promise.all([
      fetchWebUntisJson<{
        data?: {
          elements?: RawWebUntisElement[];
          formats?: RawWebUntisFormat[];
          departments?: RawWebUntisDepartment[];
          selectedFormatId?: number;
          lastImportTimestamp?: number;
        };
      }>('/api/public/timetable/weekly/pageconfig?type=4'),
      fetchWebUntisJson<{
        data?: {
          elements?: RawWebUntisElement[];
        };
      }>('/api/public/timetable/weekly/pageconfig?type=2').catch(() => ({
        data: { elements: [] },
      })),
    ]);

    const elements = roomsPayload.data?.elements ?? [];
    const formats = roomsPayload.data?.formats ?? [];
    const departments = roomsPayload.data?.departments ?? [];

    if (elements.length === 0) {
      throw new Error(
        'WebUntis devolvió un catálogo de aulas vacío en pageconfig.'
      );
    }

    const departmentId = resolveDepartmentId(departments);
    const formatId = resolveFormatId(
      formats,
      roomsPayload.data?.selectedFormatId
    );

    const roomsByName = new Map<string, RoomDirectoryEntry>();
    const missingRooms: string[] = [];

    for (const roomName of ALL_UNIQUE_ROOM_NAMES) {
      const matched = findMatchingRoomElement(roomName, elements, departmentId);
      if (matched) {
        roomsByName.set(roomName, {
          id: matched.id,
          name: matched.name ?? roomName,
          longName: (matched.longName ?? roomName).trim(),
          capacity: matched.capacity ?? 0,
        });
      } else {
        missingRooms.push(roomName);
      }
    }

    // Never poison cache if zero rooms matched
    if (roomsByName.size === 0) {
      throw new Error(
        'No se encontró ninguna de las aulas configuradas en el catálogo de WebUntis.'
      );
    }

    const teachersById = new Map<number, TeacherInfo>();
    const teachersByCode = new Map<string, TeacherInfo>();
    const teacherElements = teachersPayload.data?.elements ?? [];

    if (teacherElements.length > 0) {
      for (const t of teacherElements) {
        if (t && typeof t.id === 'number' && typeof t.name === 'string') {
          const info: TeacherInfo = {
            id: t.id,
            code: t.name.trim(),
            fullName: formatTeacherFullName(t),
          };
          teachersById.set(t.id, info);
          teachersByCode.set(info.code.toUpperCase(), info);
        }
      }
    } else if (directoryCache && directoryCache.teachersById.size > 0) {
      // Preserve last known teacher directory if the secondary teacher catalog briefly failed
      for (const [id, info] of directoryCache.teachersById) {
        teachersById.set(id, info);
      }
      for (const [code, info] of directoryCache.teachersByCode) {
        teachersByCode.set(code, info);
      }
    }

    const state: DirectoryState = {
      roomsByName,
      missingRooms,
      teachersById,
      teachersByCode,
      departmentId,
      formatId,
      lastImportTimestamp:
        typeof roomsPayload.data?.lastImportTimestamp === 'number'
          ? roomsPayload.data.lastImportTimestamp
          : null,
      fetchedAt: Date.now(),
    };
    directoryCache = state;
    return state;
  })();

  directoryPromise = promise;
  try {
    return await promise;
  } catch (err) {
    // Fallback to last known good directory if available
    if (directoryCache && directoryCache.roomsByName.size > 0) {
      console.warn(
        '[WebUntis Directory Warning] Usando directorio previo tras fallo temporal:',
        err instanceof Error ? err.message : err
      );
      return directoryCache;
    }
    throw err;
  } finally {
    if (directoryPromise === promise) {
      directoryPromise = null;
    }
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

function parseRoomWeeklyPeriods(
  roomId: number,
  directory: DirectoryState,
  rawData: {
    data?: {
      result?: {
        data?: {
          elementPeriods?: Record<string, RawWebUntisPeriod[]>;
          elements?: RawWebUntisElement[];
        };
      };
    };
  }
): { valid: boolean; byDate: Map<string, PeriodDetail[]> } {
  const byDate = new Map<string, PeriodDetail[]>();
  const resultData = rawData.data?.result?.data;
  if (!resultData || typeof resultData !== 'object') {
    return { valid: false, byDate };
  }

  const elementLookup = new Map<string, RawWebUntisElement>();
  for (const el of resultData.elements ?? []) {
    elementLookup.set(`${el.type}:${el.id}`, el);
  }

  const rawPeriods = resultData.elementPeriods?.[String(roomId)] ?? [];
  for (const period of rawPeriods) {
    const cellState = (period.cellState ?? 'STANDARD').toUpperCase();
    const isCancelled =
      cellState === 'CANCEL' ||
      cellState === 'FREE' ||
      Boolean(period.is?.cancelled);

    const roomRef = (period.elements ?? []).find(
      (el) => el.type === 4 && el.id === roomId
    );
    const roomRemoved =
      roomRef?.state === 'ABSENT' || roomRef?.state === 'CANCEL';
    if (isCancelled || roomRemoved) {
      continue;
    }

    const subjects: string[] = [];
    const subjectsAlt: string[] = [];
    const groups: string[] = [];
    const teachers: string[] = [];
    const teacherDetails: TeacherInfo[] = [];
    const seenTeacherIds = new Set<number>();

    for (const ref of period.elements ?? []) {
      const info = elementLookup.get(`${ref.type}:${ref.id}`);
      if (ref.type === 3 && info) {
        const primary = (info.longName || info.name || '').trim();
        const alt = (info.alternatename || '').trim();
        if (primary && !subjects.includes(primary)) subjects.push(primary);
        if (alt && alt !== primary && !subjectsAlt.includes(alt)) {
          subjectsAlt.push(alt);
        }
      } else if (ref.type === 1 && info) {
        const label = (info.name || info.longName || '').trim();
        if (label && !groups.includes(label)) groups.push(label);
      } else if (ref.type === 2) {
        const dirTeacher = directory.teachersById.get(ref.id);
        const fallbackCode = (info?.name || '').trim();
        const resolved: TeacherInfo =
          dirTeacher ??
          (fallbackCode
            ? directory.teachersByCode.get(fallbackCode.toUpperCase())
            : undefined) ?? {
            id: ref.id,
            code: fallbackCode || String(ref.id),
            fullName: info
              ? formatTeacherFullName(info)
              : fallbackCode || String(ref.id),
          };
        if (!seenTeacherIds.has(resolved.id)) {
          seenTeacherIds.add(resolved.id);
          teacherDetails.push(resolved);
          if (!teachers.includes(resolved.fullName)) {
            teachers.push(resolved.fullName);
          }
        }
      }
    }

    const dateKey = String(period.date);
    const detail: PeriodDetail = {
      id: period.id,
      startTime: period.startTime,
      endTime: period.endTime,
      startLabel: formatUntisTime(period.startTime),
      endLabel: formatUntisTime(period.endTime),
      cellState,
      subject:
        subjects.join(' / ') ||
        (period.lessonText || '').trim() ||
        (period.periodText || '').trim() ||
        'Actividad / Reserva',
      subjectAlt: subjectsAlt.join(' / '),
      groups,
      teachers,
      teacherDetails,
      lessonText: (period.lessonText || '').trim(),
      periodText: (period.periodText || '').trim(),
      substText: (period.substText || '').trim(),
      isExam: cellState === 'EXAM' || Boolean(period.is?.exam),
    };

    const existing = byDate.get(dateKey);
    if (existing) {
      existing.push(detail);
    } else {
      byDate.set(dateKey, [detail]);
    }
  }

  for (const [, list] of byDate) {
    list.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
  }
  return { valid: true, byDate };
}

function parseTeacherWeeklyPeriods(
  rawData: {
    data?: {
      result?: {
        data?: {
          elementPeriods?: Record<string, RawWebUntisPeriod[]>;
          elements?: RawWebUntisElement[];
        };
      };
    };
  },
  teacherId: number
): Map<string, TeacherDaySession[]> {
  const byDate = new Map<string, TeacherDaySession[]>();
  const resultData = rawData.data?.result?.data;
  if (!resultData) return byDate;

  const elementLookup = new Map<string, RawWebUntisElement>();
  for (const el of resultData.elements ?? []) {
    elementLookup.set(`${el.type}:${el.id}`, el);
  }

  const rawPeriods = resultData.elementPeriods?.[String(teacherId)] ?? [];
  for (const period of rawPeriods) {
    const cellState = (period.cellState ?? 'STANDARD').toUpperCase();
    const isCancelled =
      cellState === 'CANCEL' ||
      cellState === 'FREE' ||
      Boolean(period.is?.cancelled);
    if (isCancelled) continue;

    const subjects: string[] = [];
    const groups: string[] = [];
    const rooms: string[] = [];

    for (const ref of period.elements ?? []) {
      const info = elementLookup.get(`${ref.type}:${ref.id}`);
      if (!info) continue;
      if (ref.type === 3) {
        const label = (info.longName || info.name || '').trim();
        if (label && !subjects.includes(label)) subjects.push(label);
      } else if (ref.type === 1) {
        const label = (info.name || info.longName || '').trim();
        if (label && !groups.includes(label)) groups.push(label);
      } else if (ref.type === 4) {
        if (ref.state === 'ABSENT' || ref.state === 'CANCEL') continue;
        const label = (info.name || info.longName || '').trim();
        if (label && !rooms.includes(label)) rooms.push(label);
      }
    }

    const dateKey = String(period.date);
    const sessionItem: TeacherDaySession = {
      id: period.id,
      startTime: period.startTime,
      endTime: period.endTime,
      startLabel: formatUntisTime(period.startTime),
      endLabel: formatUntisTime(period.endTime),
      subject:
        subjects.join(' / ') ||
        (period.lessonText || '').trim() ||
        (period.periodText || '').trim() ||
        'Actividad / Reserva',
      groups,
      rooms,
      lessonText: (period.lessonText || '').trim(),
      isExam: cellState === 'EXAM' || Boolean(period.is?.exam),
    };

    const existing = byDate.get(dateKey);
    if (existing) {
      existing.push(sessionItem);
    } else {
      byDate.set(dateKey, [sessionItem]);
    }
  }

  // Merge consecutive periods of the same session in the same rooms
  for (const [dateKey, list] of byDate) {
    list.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
    const merged: TeacherDaySession[] = [];
    for (const item of list) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.endTime === item.startTime &&
        prev.subject === item.subject &&
        prev.rooms.join(',') === item.rooms.join(',') &&
        prev.groups.join(',') === item.groups.join(',')
      ) {
        prev.endTime = item.endTime;
        prev.endLabel = item.endLabel;
      } else {
        merged.push({ ...item });
      }
    }
    byDate.set(dateKey, merged);
  }

  return byDate;
}

async function fetchRoomsForWeek(
  weekKey: string,
  directory: DirectoryState,
  previousEntry?: WeekCacheEntry
): Promise<{
  byDateAndRoom: Map<string, Map<string, PeriodDetail[]>>;
  syncedRooms: number;
  failedRooms: string[];
}> {
  const roomsToFetch = ALL_UNIQUE_ROOM_NAMES.map((name) => ({
    name,
    entry: directory.roomsByName.get(name),
  }));

  const byDateAndRoom = new Map<string, Map<string, PeriodDetail[]>>();
  const failedRooms: string[] = [];
  let syncedRooms = 0;

  await mapWithConcurrency(
    roomsToFetch,
    FETCH_CONCURRENCY,
    async ({ name, entry }) => {
      if (!entry) {
        failedRooms.push(name);
        return;
      }

      const query = `/api/public/timetable/weekly/data?elementType=4&elementId=${entry.id}&date=${encodeURIComponent(weekKey)}&formatId=${directory.formatId}`;
      try {
        const raw = await fetchWebUntisJson<{
          data?: {
            result?: {
              data?: {
                elementPeriods?: Record<string, RawWebUntisPeriod[]>;
                elements?: RawWebUntisElement[];
              };
            };
          };
        }>(query);

        const parsed = parseRoomWeeklyPeriods(entry.id, directory, raw);
        if (!parsed.valid) {
          throw new Error(`Estructura semanal vacía para ${name}`);
        }

        syncedRooms += 1;
        for (const [dateKey, periods] of parsed.byDate) {
          let dateMap = byDateAndRoom.get(dateKey);
          if (!dateMap) {
            dateMap = new Map<string, PeriodDetail[]>();
            byDateAndRoom.set(dateKey, dateMap);
          }
          dateMap.set(name, periods);
        }
      } catch (roomErr) {
        failedRooms.push(name);
        console.warn(
          `[WebUntis Room Sync Warning] Fallo en ${name} (id=${entry.id}):`,
          roomErr instanceof Error ? roomErr.message : roomErr
        );
        // Preserve previous valid periods for this specific room if available
        if (previousEntry) {
          for (const [dateKey, prevDateMap] of previousEntry.byDateAndRoom) {
            const prevPeriods = prevDateMap.get(name);
            if (prevPeriods) {
              let dateMap = byDateAndRoom.get(dateKey);
              if (!dateMap) {
                dateMap = new Map<string, PeriodDetail[]>();
                byDateAndRoom.set(dateKey, dateMap);
              }
              dateMap.set(name, prevPeriods);
            }
          }
        }
      }
    }
  );

  return { byDateAndRoom, syncedRooms, failedRooms };
}

function clearTeacherCacheForWeek(weekKey: string): void {
  const suffix = `:${weekKey}`;
  for (const key of teacherWeekCache.keys()) {
    if (key.endsWith(suffix)) {
      teacherWeekCache.delete(key);
    }
  }
}

async function fetchWeekData(
  weekKey: string,
  forceRefresh: boolean
): Promise<{
  entry: WeekCacheEntry;
  directory: DirectoryState;
  cached: boolean;
  staleFallback: boolean;
}> {
  const existing = weekCache.get(weekKey);
  const effectiveTtl =
    existing && existing.failedRooms.length > 0
      ? PARTIAL_WEEK_CACHE_TTL_MS
      : WEEK_CACHE_TTL_MS;
  const isFresh =
    Boolean(existing) && Date.now() - existing!.fetchedAt < effectiveTtl;

  if (!forceRefresh && isFresh && directoryCache) {
    return {
      entry: existing!,
      directory: directoryCache,
      cached: true,
      staleFallback: false,
    };
  }

  if (forceRefresh && existing && directoryCache) {
    const lastRefresh = lastManualRefresh.get(weekKey) ?? 0;
    if (Date.now() - lastRefresh < REFRESH_COOLDOWN_MS) {
      return {
        entry: existing,
        directory: directoryCache,
        cached: true,
        staleFallback: false,
      };
    }
    lastManualRefresh.set(weekKey, Date.now());
  }

  if (forceRefresh) {
    clearTeacherCacheForWeek(weekKey);
  }

  const inFlight = weekInFlight.get(weekKey);
  if (inFlight && !forceRefresh) {
    const entry = await inFlight;
    const directory = await getRoomDirectory(false);
    return { entry, directory, cached: false, staleFallback: false };
  }

  let resolvedDirectory: DirectoryState | null = null;

  const fetchPromise = (async (): Promise<WeekCacheEntry> => {
    // Always refresh directory on explicit forceRefresh so new WebUntis imports,
    // room IDs, formatId, teachers, and lastImportTimestamp are picked up immediately.
    let directory = await getRoomDirectory(forceRefresh);
    let result = await fetchRoomsForWeek(weekKey, directory, existing);

    // Self-healing: if too many rooms failed with a cached directory (e.g. WebUntis
    // re-imported data and shifted elementIds/formatId), force-renew session + directory and retry once.
    const failureRatio =
      ALL_UNIQUE_ROOM_NAMES.length > 0
        ? result.failedRooms.length / ALL_UNIQUE_ROOM_NAMES.length
        : 0;
    if (!forceRefresh && failureRatio > 0.2) {
      console.warn(
        `[WebUntis Self-Heal] ${result.failedRooms.length}/${ALL_UNIQUE_ROOM_NAMES.length} aulas fallaron; renovando sesión y catálogo...`
      );
      sessionCache = null;
      directory = await getRoomDirectory(true);
      result = await fetchRoomsForWeek(weekKey, directory, existing);
    }

    if (result.syncedRooms === 0) {
      throw new Error(
        'No se pudo sincronizar ninguna aula desde WebUntis en este intento.'
      );
    }

    resolvedDirectory = directory;
    lastSyncError = null;

    const cacheEntry: WeekCacheEntry = {
      weekKey,
      fetchedAt: Date.now(),
      syncedRooms: result.syncedRooms,
      failedRooms: result.failedRooms,
      byDateAndRoom: result.byDateAndRoom,
    };

    if (weekCache.size >= MAX_CACHED_WEEKS && !weekCache.has(weekKey)) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of weekCache) {
        if (v.fetchedAt < oldestTime) {
          oldestTime = v.fetchedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) {
        weekCache.delete(oldestKey);
      }
    }
    weekCache.set(weekKey, cacheEntry);
    return cacheEntry;
  })();

  weekInFlight.set(weekKey, fetchPromise);
  try {
    const entry = await fetchPromise;
    const directory = resolvedDirectory ?? (await getRoomDirectory(false));
    return { entry, directory, cached: false, staleFallback: false };
  } catch (err) {
    lastSyncError = {
      message: err instanceof Error ? err.message : String(err),
      at: new Date().toISOString(),
    };
    if (existing && directoryCache) {
      console.warn(
        '[WebUntis Fallback] Sirviendo última copia válida tras error:',
        lastSyncError.message
      );
      return {
        entry: existing,
        directory: directoryCache,
        cached: true,
        staleFallback: true,
      };
    }
    throw err;
  } finally {
    if (weekInFlight.get(weekKey) === fetchPromise) {
      weekInFlight.delete(weekKey);
    }
  }
}

async function fetchTeacherWeekData(
  teacherId: number,
  weekKey: string,
  directory: DirectoryState,
  forceRefresh = false
): Promise<TeacherWeekCacheEntry> {
  const cacheKey = `${teacherId}:${weekKey}`;
  const existing = teacherWeekCache.get(cacheKey);
  if (
    !forceRefresh &&
    existing &&
    Date.now() - existing.fetchedAt < TEACHER_CACHE_TTL_MS
  ) {
    return existing;
  }

  const inFlight = teacherWeekInFlight.get(cacheKey);
  if (inFlight && !forceRefresh) {
    return inFlight;
  }

  const promise = (async (): Promise<TeacherWeekCacheEntry> => {
    const query = `/api/public/timetable/weekly/data?elementType=2&elementId=${teacherId}&date=${encodeURIComponent(weekKey)}&formatId=${directory.formatId}`;
    const raw = await fetchWebUntisJson<{
      data?: {
        result?: {
          data?: {
            elementPeriods?: Record<string, RawWebUntisPeriod[]>;
            elements?: RawWebUntisElement[];
          };
        };
      };
    }>(query);
    const byDate = parseTeacherWeeklyPeriods(raw, teacherId);
    const entry: TeacherWeekCacheEntry = {
      fetchedAt: Date.now(),
      byDate,
    };
    if (teacherWeekCache.size >= MAX_CACHED_TEACHERS) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of teacherWeekCache) {
        if (v.fetchedAt < oldestTime) {
          oldestTime = v.fetchedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) teacherWeekCache.delete(oldestKey);
    }
    teacherWeekCache.set(cacheKey, entry);
    return entry;
  })();

  teacherWeekInFlight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    if (teacherWeekInFlight.get(cacheKey) === promise) {
      teacherWeekInFlight.delete(cacheKey);
    }
  }
}

function buildWeekSummary(weekEntry: WeekCacheEntry): WeekDaySummary[] {
  return Array.from({ length: 6 }, (_, dayIndex) => {
    const dayIso = addDaysISO(weekEntry.weekKey, dayIndex);
    const compact = dayIso.replaceAll('-', '');
    const roomMap = weekEntry.byDateAndRoom.get(compact);
    let activeRooms = 0;
    let occupiedSlots = 0;

    if (roomMap) {
      for (const roomName of ALL_UNIQUE_ROOM_NAMES) {
        const periods = roomMap.get(roomName) ?? [];
        if (periods.length === 0) continue;
        let roomOcc = 0;
        for (const slot of TIME_SLOTS) {
          if (
            periods.some(
              (p) => p.startTime < slot.endTime && p.endTime > slot.startTime
            )
          ) {
            roomOcc += 1;
          }
        }
        if (roomOcc > 0) {
          activeRooms += 1;
          occupiedSlots += roomOcc;
        }
      }
    }

    return {
      date: dayIso,
      activeRooms,
      occupiedSlots,
    };
  });
}

function buildDayResponse(
  isoDate: string,
  weekEntry: WeekCacheEntry,
  directory: DirectoryState,
  cached: boolean,
  staleFallback: boolean
): DayTimetableResponse {
  const dateCompact = isoDate.replaceAll('-', '');
  const roomMap = weekEntry.byDateAndRoom.get(dateCompact);

  const grids: GridDaySchedule[] = ROOM_GROUPS.map((group) => {
    let totalOccupiedSlots = 0;
    let activeRoomsCount = 0;

    const rooms: RoomDaySchedule[] = group.rooms.map((roomName) => {
      const dirInfo = directory.roomsByName.get(roomName);
      const periods = roomMap?.get(roomName) ?? [];

      const slots: SlotState[] = TIME_SLOTS.map((slot) => {
        let state: SlotState = 'free';
        for (const p of periods) {
          if (p.startTime < slot.endTime && p.endTime > slot.startTime) {
            if (p.isExam) {
              return 'exam';
            }
            state = 'occupied';
          }
        }
        return state;
      });

      const occupiedSlotsCount = slots.filter((s) => s !== 'free').length;
      if (occupiedSlotsCount > 0) {
        activeRoomsCount += 1;
        totalOccupiedSlots += occupiedSlotsCount;
      }

      return {
        name: roomName,
        longName: dirInfo?.longName ?? roomName,
        elementId: dirInfo?.id ?? null,
        capacity: dirInfo?.capacity ?? 0,
        slots,
        periods,
        occupiedSlotsCount,
      };
    });

    const totalSlots = rooms.length * TIME_SLOTS.length;
    const occupancyPercent =
      totalSlots > 0 ? Math.round((totalOccupiedSlots / totalSlots) * 100) : 0;

    return {
      id: group.id,
      shortLabel: group.shortLabel,
      title: group.title,
      subtitle: group.subtitle,
      isSpecial: Boolean(group.isSpecial),
      rooms,
      activeRoomsCount,
      occupiedSlots: totalOccupiedSlots,
      totalSlots,
      occupancyPercent,
    };
  });

  const missingRooms = Array.from(
    new Set([...directory.missingRooms, ...weekEntry.failedRooms])
  );

  return {
    date: isoDate,
    weekKey: weekEntry.weekKey,
    centerCode: CENTER_CODE,
    centerName: CENTER_NAME,
    webUntisUrl: `${WEBUNTIS_BASE}/?date=${encodeURIComponent(isoDate)}#/basic/timetablePublic`,
    lastUpdated: new Date(weekEntry.fetchedAt).toISOString(),
    lastImportTimestamp: directory.lastImportTimestamp,
    syncedRooms: weekEntry.syncedRooms,
    totalRooms: ALL_UNIQUE_ROOM_NAMES.length,
    cached,
    staleFallback,
    missingRooms,
    resolvedFormatId: directory.formatId,
    weekSummary: buildWeekSummary(weekEntry),
    grids,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.get('/api/health', async (req, res) => {
    const checkLive = req.query.check === 'live';
    if (checkLive) {
      try {
        const dir = await getRoomDirectory(true);
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          center: CENTER_CODE,
          liveCheck: true,
          mappedRooms: dir.roomsByName.size,
          totalRooms: ALL_UNIQUE_ROOM_NAMES.length,
          missingRooms: dir.missingRooms,
          departmentId: dir.departmentId,
          formatId: dir.formatId,
          lastImportTimestamp: dir.lastImportTimestamp,
          cachedWeeks: weekCache.size,
        });
        return;
      } catch (err) {
        res.status(502).json({
          ok: false,
          center: CENTER_CODE,
          liveCheck: true,
          error:
            err instanceof Error
              ? err.message
              : 'Error comprobando conexión en vivo con WebUntis.',
        });
        return;
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      center: CENTER_CODE,
      directoryLoaded: Boolean(directoryCache),
      mappedRooms: directoryCache?.roomsByName.size ?? 0,
      totalRooms: ALL_UNIQUE_ROOM_NAMES.length,
      missingRooms: directoryCache?.missingRooms ?? [],
      departmentId: directoryCache?.departmentId ?? DEPARTMENT_ID,
      formatId: directoryCache?.formatId ?? DEFAULT_FORMAT_ID,
      lastImportTimestamp: directoryCache?.lastImportTimestamp ?? null,
      cachedWeeks: weekCache.size,
      lastSyncError,
    });
  });

  app.get('/api/timetable', async (req, res) => {
    const rawDate =
      typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const forceRefresh = req.query.refresh === '1' || req.query.force === '1';

    if (!isValidISODate(rawDate)) {
      res.status(400).json({
        error:
          'Formato de fecha no válido. Utiliza AAAA-MM-DD (entre 2020 y 2035).',
      });
      return;
    }

    try {
      const weekKey = getMondayKey(rawDate);
      const weekResult = await fetchWeekData(weekKey, forceRefresh);
      const responsePayload = buildDayResponse(
        rawDate,
        weekResult.entry,
        weekResult.directory,
        weekResult.cached,
        weekResult.staleFallback
      );
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.json(responsePayload);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Error al consultar los horarios públicos de WebUntis.';
      console.error('[WebUntis API Error]', message);
      res.status(502).json({
        error:
          'No se pudo conectar con WebUntis en este momento. Inténtalo de nuevo.',
      });
    }
  });

  app.get('/api/teacher-schedule', async (req, res) => {
    const rawDate =
      typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const rawTeacherId =
      typeof req.query.teacherId === 'string' ? req.query.teacherId.trim() : '';
    const forceRefresh = req.query.refresh === '1' || req.query.force === '1';
    const teacherId = Number(rawTeacherId);

    if (!isValidISODate(rawDate)) {
      res.status(400).json({ error: 'Formato de fecha no válido.' });
      return;
    }
    if (!Number.isInteger(teacherId) || teacherId <= 0) {
      res.status(400).json({ error: 'Identificador de docente no válido.' });
      return;
    }

    try {
      const weekKey = getMondayKey(rawDate);
      const directory = await getRoomDirectory(false);
      const weekData = await fetchTeacherWeekData(
        teacherId,
        weekKey,
        directory,
        forceRefresh
      );
      const dateCompact = rawDate.replaceAll('-', '');
      const sessions = weekData.byDate.get(dateCompact) ?? [];
      const teacher = directory.teachersById.get(teacherId) ?? {
        id: teacherId,
        code: String(teacherId),
        fullName: String(teacherId),
      };

      const payload: TeacherScheduleResponse = {
        date: rawDate,
        teacher,
        sessions,
      };
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.json(payload);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Error al consultar el horario del docente.';
      console.error('[WebUntis Teacher API Error]', message);
      res.status(502).json({
        error: 'No se pudo cargar el horario completo del docente.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EIB 306 Horarios server running on http://0.0.0.0:${PORT}`);
    // Pre-warm WebUntis session & room directory in background so first load is fast
    // and any configuration mismatch is caught immediately in server logs.
    getRoomDirectory(false)
      .then((dir) => {
        console.log(
          `[WebUntis Ready] Centro ${CENTER_CODE} · ${dir.roomsByName.size}/${ALL_UNIQUE_ROOM_NAMES.length} aulas mapeadas (dept=${dir.departmentId}, format=${dir.formatId})`
        );
      })
      .catch((err) => {
        console.warn(
          '[WebUntis Warmup Warning]',
          err instanceof Error ? err.message : err
        );
      });
  });
}

startServer();
