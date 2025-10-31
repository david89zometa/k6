import http from 'k6/http';
import { sleep, check, group } from 'k6';
import { Trend, Rate, Counter } from 'k6/metrics';
import { randomSeed, uuidv4 } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

// ====== FIX: proteger __ENV y centralizar params ======
/* eslint-disable no-undef */
const ENV = (typeof __ENV === 'object' && __ENV) ? __ENV : {};
const BASE_URL       = (ENV.TARGET || 'http://35.241.50.156/public').replace(/\/+$/,''); // sin slash final
const ARRIVAL_RATE   = Number(ENV.RATE || '3300');   // ≈ 20k usuarios con think~6s
const SOAK_RPS       = Number(ENV.SOAK_RPS || '2500');
const SPIKE_RPS      = Number(ENV.SPIKE_RPS || '5000');
const TLS_SKIP       = String(ENV.TLS_SKIP || 'true') === 'true';
const DISCARD_BODY   = String(ENV.DISCARD || 'true') === 'true';
const HEADERS = {
  'User-Agent': 'k6-loadtest',
  'Accept': 'text/html,application/json',
};
/* eslint-enable no-undef */

randomSeed(42);

// ====== MÉTRICAS ======
export const errorRate     = new Rate('errors');
export const http5xx       = new Rate('http_5xx');
export const ttfb          = new Trend('ttfb');            // time to first byte
export const html          = new Trend('html_render_ms');  // receiving + sending
export const loginFailures = new Counter('login_failures');

// ====== OPCIONES ======
export const options = {
  insecureSkipTLSVerify: TLS_SKIP,
  discardResponseBodies: DISCARD_BODY,
  summaryTrendStats: ['avg','min','max','p(50)','p(90)','p(95)','p(99)'],
  thresholds: {
    http_req_failed:   ['rate<0.01'],            // <1% fallos
    http_req_duration: ['p(95)<800','p(99)<1500'],
    'ttfb':            ['p(95)<400'],
    'errors':          ['rate<0.01'],
    'http_5xx':        ['rate<0.005'],
    'login_failures':  ['count<50'],
  },
  scenarios: {
    // 1) Ramp de llegada principal (modela usuarios concurrentes por tasa)
    ramp_arrival: {
      executor: 'ramping-arrival-rate',
      startRate: Math.max(1, Math.floor(ARRIVAL_RATE * 0.1)),
      timeUnit: '1s',
      preAllocatedVUs: 4000,     // ajusta según la potencia del inductor
      maxVUs: 20000,
      stages: [
        { target: Math.floor(ARRIVAL_RATE * 0.5),  duration: '3m' },
        { target: Math.floor(ARRIVAL_RATE * 0.75), duration: '3m' },
        { target: ARRIVAL_RATE,                    duration: '6m' }, // meseta ≈ 20k usuarios
        { target: 0,                                duration: '1m' },
      ],
      exec: 'mainFlow',
    },

    // 2) Pico (spike) para resiliencia
    spike: {
      executor: 'constant-arrival-rate',
      startTime: '14m',
      duration: '2m',
      rate: SPIKE_RPS,
      timeUnit: '1s',
      preAllocatedVUs: 6000,
      maxVUs: 20000,
      exec: 'browseOnly',
    },

    // 3) Soak (carga sostenida)
    soak: {
      executor: 'constant-arrival-rate',
      startTime: '16m',
      duration: '10m',
      rate: SOAK_RPS,
      timeUnit: '1s',
      preAllocatedVUs: 5000,
      maxVUs: 20000,
      exec: 'mainFlow',
    },
  },
};

// ====== DATA / HELPERS ======
const publicEndpoints = [
  '/', '/health', '/status', '/assets/app.css', '/assets/app.js',
].map(p => `${BASE_URL}${p.startsWith('/') ? p : '/' + p}`);

const userJourneys = [
  { name: 'home',       weight: 4, path: '/' },
  { name: 'catalog',    weight: 2, path: '/catalog' },
  { name: 'detail',     weight: 2, path: '/item/123' },
  { name: 'search',     weight: 1, path: '/search?q=test' },
  { name: 'static_css', weight: 1, path: '/assets/app.css' },
  { name: 'static_js',  weight: 1, path: '/assets/app.js' },
];

function pickWeighted(arr) {
  const total = arr.reduce((s, a) => s + a.weight, 0);
  let r = Math.random() * total;
  for (const a of arr) {
    r -= a.weight;
    if (r <= 0) return a;
  }
  return arr[arr.length - 1];
}

function think(minMs = 300, maxMs = 1200) {
  sleep((Math.random() * (maxMs - minMs) + minMs) / 1000);
}

// ====== SETUP/TEARDOWN ======
export function setup() {
  // Si necesitas preparar datos previos, tokens, seeds, etc.
  return { seed: uuidv4() };
}

export function teardown(data) {
  // Limpieza si aplica
}

// ====== FLOWS ======
export function mainFlow(data) {
  const jar = http.cookieJar();
  const sessionId = uuidv4();
  jar.set(BASE_URL, 'sid', sessionId);

  // 1) Warm/static (útil para cache/CDN)
  group('warmup-static', () => {
    for (const url of publicEndpoints) {
      const res = http.get(url, { headers: HEADERS, tags: { endpoint: 'static' } });
      record(res);
      think(50, 150);
    }
  });

  // 2) Navegación típica
  group('browse', () => {
    for (let i = 0; i < 3; i++) {
      const step = pickWeighted(userJourneys);
      const url = `${BASE_URL}${step.path.startsWith('/') ? step.path : '/' + step.path}`;
      const res = http.get(url, { headers: HEADERS, tags: { endpoint: step.name } });
      record(res);
      const ok = check(res, { 'status 2xx/3xx': (r) => r.status >= 200 && r.status < 400 });
      if (!ok) errorRate.add(1);
      think(300, 1200);
    }
  });

  // 3) (Opcional) Login POST simulado
  group('login', () => {
    const payload = JSON.stringify({ user: `user_${sessionId}`, pass: 'x' });
    const res = http.post(`${BASE_URL}/api/login`, payload, {
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      tags: { endpoint: 'login' },
    });
    record(res);
    if (!(res.status === 200 || res.status === 201 || res.status === 204)) {
      loginFailures.add(1);
      errorRate.add(1);
    }
    think(300, 800);
  });
}

export function browseOnly() {
  const step = pickWeighted(userJourneys);
  const url = `${BASE_URL}${step.path.startsWith('/') ? step.path : '/' + step.path}`;
  const res = http.get(url, { headers: HEADERS, tags: { endpoint: step.name } });
  record(res);
  const ok = check(res, { 'status ok': (r) => r.status >= 200 && r.status < 400 });
  if (!ok) errorRate.add(1);
  sleep(0.2);
}

// ====== RECORD MÉTRICAS POR REQ ======
function record(res) {
  const t = res.timings;
  ttfb.add(t.waiting);                    // TTFB
  html.add(t.receiving + t.sending);      // aprox "render" en servidor
  if (res.status >= 500) http5xx.add(1);
}
