import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

// ==== ENV seguro ====
/* eslint-disable no-undef */
const ENV = (typeof __ENV === 'object' && __ENV) ? __ENV : {};
const TARGET = String(ENV.TARGET || 'http://35.241.50.156/public').replace(/\/+$/,'');
const THINK_MIN_MS = Number(ENV.THINK_MIN_MS || '3000');  // 3s
const THINK_MAX_MS = Number(ENV.THINK_MAX_MS || '15000');  // 7s
/* eslint-enable no-undef */

// ==== Métricas ====
export const ErrorRate = new Rate('errors');
export const TTFB = new Trend('ttfb');

// ==== Escenario: 20k VUs ====
export const options = {
  discardResponseBodies: true,
  insecureSkipTLSVerify: true,
  scenarios: {
    arr_20k_like: {
      executor: 'ramping-arrival-rate',
      timeUnit: '1s',
      preAllocatedVUs: 5000,  // reserva
      maxVUs: 25000,          // techo
      startRate: 200,
      stages: [
        { target: 1000, duration: '4m' },
        { target: 2000, duration: '6m' },
        { target: 3300, duration: '10m' }, // “equivale” a ~20k concurrentes
        { target: 3300, duration: '10m' },
        { target: 0,    duration: '2m'  },
      ],
      exec: 'default', // tu función
    },
  },
};
// ==== Test de una sola petición por iteración ====
export default function () {
  const res = http.get(`${TARGET}?cb=${Math.random()}`, {
    tags: { endpoint: 'root' },
    redirects: 5,
  });

  TTFB.add(res.timings.waiting);
  const ok = check(res, {
    'status 200/302': (r) => r.status === 200 || r.status === 302,
  });
  if (!ok) ErrorRate.add(1);

  const think = Math.max(0, Math.random() * (THINK_MAX_MS - THINK_MIN_MS) + THINK_MIN_MS);
  sleep(think / 1000);
}
