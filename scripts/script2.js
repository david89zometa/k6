import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

const target = __ENV.TARGET || 'http://34.71.203.93/public/'; // puede pasar URL por env
export const ErrorRate = new Rate('errors');
export const TTFB = new Trend('ttfb');

export const options = {
  discardResponseBodies: true,              // evita que el cliente sea el cuello de botella
  insecureSkipTLSVerify: true,              // quita si usas HTTPS válido
  thresholds: {                             // SLAs
    http_req_failed: ['rate<0.01'],         // <1% errores
    http_req_duration: ['p(95)<800'],       // p95 < 800 ms
    'errors': ['rate<0.01'],
    'ttfb': ['p(95)<400'],
  },
  scenarios: {
    // 1) Carga en RPS controlado (mejor para backend/DB)
    ramp_rps: {
      executor: 'ramping-arrival-rate',
      startRate: 20,             // 20 req/s
      timeUnit: '1s',
      preAllocatedVUs: 200,      // reserva VUs
      maxVUs: 1000,              // techo (k6 escalará si hace falta)
      stages: [
        { target: 100, duration: '2m' },    // sube a 100 rps
        { target: 200, duration: '3m' },    // sube a 200 rps
        { target: 400, duration: '5m' },    // sube a 400 rps (estrés)
        { target: 0,   duration: '1m' },    // enfriamiento
      ],
    },

    // 2) Pico brusco (spike) para ver resiliencia
    spike: {
      executor: 'constant-arrival-rate',
      startTime: '12m',
      duration: '2m',
      rate: 600,                 // 600 req/s
      timeUnit: '1s',
      preAllocatedVUs: 500,
      maxVUs: 1000,
    },

    // 3) Soak corto (estabilidad a carga sostenida)
    soak: {
      executor: 'constant-arrival-rate',
      startTime: '14m',
      duration: '10m',
      rate: 250,                 // 250 req/s sostenidos
      timeUnit: '1s',
      preAllocatedVUs: 300,
      maxVUs: 1000,
    },
  },
};

export default function () {
  const res = http.get(`${target}?cb=${Math.random()}`); // evita cache
  TTFB.add(res.timings.waiting);
  const ok = check(res, {
    'status 200/302': r => r.status === 200 || r.status === 302,
    'body not empty': r => r.body && r.body.length > 0,
  });
  if (!ok) ErrorRate.add(1);
  sleep(Math.random() * 0.2); // pequeño think-time aleatorio
}
